// Exporter SWIFT Messages View Component
// Read-only view for exporters to track LC and payment status

import React, { useState, useEffect } from 'react';
import {
  Card,
  Table,
  Tag,
  Timeline,
  Descriptions,
  Alert,
  Space,
  Input,
  Select,
  Modal,
  Tabs,
  Empty,
  Tooltip,
  Progress,
} from 'antd';
import { PendingClockAntButton as Button } from '@/components/common/PendingClockAntButton';
import {
  EyeOutlined,
  SearchOutlined,
  ReloadOutlined,
  CheckCircleOutlined,
  ClockCircleOutlined,
  DollarOutlined,
  FileTextOutlined,
  BankOutlined,
} from '@ant-design/icons';
import type { ColumnsType } from 'antd/es/table';
import dayjs from 'dayjs';
import relativeTime from 'dayjs/plugin/relativeTime';
import axios from 'axios';
import { API_BASE_URL } from '@/config/api.config';
import BlockchainSignatureVerification from '@/components/documents/BlockchainSignatureVerification';
import logger from '../../utils/logger';

dayjs.extend(relativeTime);

const { Option } = Select;
const { TabPane } = Tabs;

const getLcIssuedDate = (lc: any): string | undefined =>
  lc?.issuedDate || lc?.issueDate || lc?.IssueDate || lc?.issue_date || lc?.IssuedDate || undefined;

interface SWIFTMessage {
  messageId: string;
  messageType: string;
  swiftReference: string;
  linkedLcId?: string;
  linkedPaymentId?: string;
  amount: number;
  currency: string;
  status: string;
  createdAt: string;
  sentDate?: string;
  receivedDate?: string;
  receivedBy?: string;
  processedBy?: string;
  beneficiary?: string;
}

interface LCStatus {
  lcId: string;
  lcNumber: string;
  amount: number;
  currency: string;
  status: string;
  issuedDate?: string;
  expiryDate?: string;
  messages: SWIFTMessage[];
}

interface SWIFTMessagesViewProps {
  initialLcStatuses?: any[];
  exporterId?: string;
  onRefresh?: () => void | Promise<void>;
}

const SWIFTMessagesView: React.FC<SWIFTMessagesViewProps> = ({ initialLcStatuses, exporterId: propsExporterId, onRefresh }) => {
  const [lcStatuses, setLcStatuses] = useState<LCStatus[]>([]);
  const [loading, setLoading] = useState(false);
  const [selectedLC, setSelectedLC] = useState<LCStatus | null>(null);
  const [detailModalVisible, setDetailModalVisible] = useState(false);
  const [searchText, setSearchText] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');

  const exporterId = propsExporterId || localStorage.getItem('userId');

  useEffect(() => {
    // Render parent data immediately, then refresh from the ledger-backed API.
    if (initialLcStatuses && initialLcStatuses.length > 0) {
      logger.debug('[SWIFT VIEW] Using initial LC data from parent:', initialLcStatuses.length);
      // Map the initial data to include empty messages array if not present
      const mappedLCs = initialLcStatuses.map((lc: any) => ({
        lcId: lc.lcId,
        lcNumber: lc.lcId,
        amount: lc.amount || 0,
        currency: lc.currency || 'USD',
        status: lc.status || 'REQUESTED',
        issuedDate: getLcIssuedDate(lc),
        expiryDate: lc.expiryDate,
        messages: lc.messages || [],
      }));
      setLcStatuses(mappedLCs);
    }
    loadLCStatuses();
    
    // Refresh every 60 seconds
    const interval = setInterval(loadLCStatuses, 60000);
    
    return () => clearInterval(interval);
  }, [initialLcStatuses]);

  const loadLCStatuses = async () => {
    setLoading(true);
    try {
      // Get exporter's LCs
      const lcsResponse = await axios.get(`${API_BASE_URL}/banking/lc`, {
        params: { exporterId },
        headers: { Authorization: `Bearer ${localStorage.getItem('authToken')}` }
      });

      if (lcsResponse.data.success) {
        const lcs = lcsResponse.data.data || [];
        
        // For each LC, get related SWIFT messages
        const lcStatusesPromises = lcs.map(async (lc: any) => {
          let issuedDate = getLcIssuedDate(lc);
          const lcStatus = String(lc.status || lc.Status || '').trim().toUpperCase();
          // The list endpoint normally repairs a missing issue date from
          // Fabric. For older rows or a temporarily stale list response,
          // ask the single-LC endpoint before displaying "-" for an LC that
          // has already been issued. Never substitute CreatedAt, because
          // that is not the legal issuance date for a requested LC.
          if (!issuedDate && ['ISSUED', 'AMENDED', 'FOREX_ALLOCATED', 'UTILIZED', 'PAYMENT_RELEASED', 'SETTLED'].includes(lcStatus)) {
            try {
              const detailResponse = await axios.get(
                `${API_BASE_URL}/banking/lc/${encodeURIComponent(lc.lcId)}`,
                { headers: { Authorization: `Bearer ${localStorage.getItem('authToken')}` } }
              );
              if (detailResponse.data?.success) {
                issuedDate = getLcIssuedDate(detailResponse.data.data);
              }
            } catch (error) {
              logger.warn(`[SWIFT VIEW] Could not recover issued date for LC ${lc.lcId}:`, error);
            }
          }

          try {
            const messagesResponse = await axios.get(`${API_BASE_URL}/swift/messages`, {
              params: { lcId: lc.lcId },
              headers: { Authorization: `Bearer ${localStorage.getItem('authToken')}` }
            });
            
            const messages = messagesResponse.data.success ? messagesResponse.data.data : [];
            const ledgerMessages = (Array.isArray(messages) ? messages : []).map((message: any) => ({
              ...message,
              receivedBy: message.receivedBy || message.ReceivedBy || '',
              processedBy: message.processedBy || message.ProcessedBy || '',
            }));

            return {
              lcId: lc.lcId,
              lcNumber: lc.lcNumber || lc.lcId,
              amount: lc.amount,
              currency: lc.currency || 'USD',
              status: lcStatus || lc.status,
              issuedDate,
              expiryDate: lc.expiryDate,
              messages: ledgerMessages,
            };
          } catch (error) {
            logger.error(`Failed to load messages for LC ${lc.lcId}:`, error);
            return {
              lcId: lc.lcId,
              lcNumber: lc.lcNumber || lc.lcId,
              amount: lc.amount,
              currency: lc.currency || 'USD',
              status: lcStatus || lc.status,
              issuedDate,
              expiryDate: lc.expiryDate,
              messages: [],
            };
          }
        });

        const lcStatuses = await Promise.all(lcStatusesPromises);
        setLcStatuses(lcStatuses);
        setSelectedLC((current) => current
          ? lcStatuses.find((lc) => lc.lcId === current.lcId) || current
          : current);
      }
    } catch (error) {
      logger.error('Failed to load LC statuses:', error);
    } finally {
      setLoading(false);
    }
  };

  const getStatusColor = (status: string): string => {
    // LC statuses only (TEST-STATUS-MATRIX: REQUESTED → APPROVED → ISSUED
    // → FOREX_ALLOCATED → AMENDED → UTILIZED → PAYMENT_RELEASED → SETTLED,
    // plus REJECTED/EXPIRED). DOCUMENTS_SUBMITTED is a payment status, never
    // an LC status, so it has no entry here.
    const colors: Record<string, string> = {
      'REQUESTED': 'blue',
      'APPROVED': 'cyan',
      'ISSUED': 'green',
      'FOREX_ALLOCATED': 'teal',
      'AMENDED': 'gold',
      'UTILIZED': 'orange',
      'PAYMENT_RELEASED': 'lime',
      // The completed LC/payment state is SETTLED — see
      // TEST-STATUS-MATRIX §17 #15; settled LCs keep their purple chip.
      'SETTLED': 'purple',
      'REJECTED': 'red',
      'EXPIRED': 'default',
    };
    return colors[status] || 'default';
  };

  const getMessageTypeColor = (type: string): string => {
    const colors: Record<string, string> = {
      'MT700': 'blue',
      'MT710': 'cyan',
      'MT750': 'red',
      'MT752': 'orange',
      'MT754': 'gold',
      'MT103': 'magenta',
      'MT910': 'lime',
    };
    return colors[type] || 'default';
  };

  const getPaymentProgress = (lc: LCStatus): number => {
    // SWIFT message types such as MT710, MT752, and MT754 are conditional;
    // counting them as six mandatory stages made drafts inflate progress and
    // settled payments appear incomplete. The LC ledger status is the
    // authoritative end-to-end workflow milestone.
    const workflowStages = ['REQUESTED', 'APPROVED', 'ISSUED', 'FOREX_ALLOCATED', 'UTILIZED', 'PAYMENT_RELEASED', 'SETTLED'];
    const status = String(lc.status || '').trim().toUpperCase();
    const normalizedStatus = status === 'AMENDED' ? 'ISSUED' : status;
    const stageIndex = workflowStages.indexOf(normalizedStatus);
    return stageIndex <= 0 ? 0 : Math.round((stageIndex / (workflowStages.length - 1)) * 100);
  };

  const viewLCDetails = (lc: LCStatus) => {
    setSelectedLC(lc);
    setDetailModalVisible(true);
  };

  const filteredLCs = lcStatuses.filter(lc => {
    if (statusFilter !== 'all' && lc.status !== statusFilter) return false;
    if (searchText && !(lc.lcNumber || '').toLowerCase().includes(searchText.toLowerCase())) return false;
    return true;
  });

  const columns: ColumnsType<LCStatus> = [
    {
      title: 'LC Number',
      dataIndex: 'lcNumber',
      key: 'lcNumber',
      render: (text: string) => <strong>{text}</strong>,
    },
    {
      title: 'Amount',
      key: 'amount',
      render: (_: any, record: LCStatus) => (
        <span style={{ fontWeight: 'bold' }}>
          {record.currency} {record.amount.toLocaleString()}
        </span>
      ),
    },
    {
      title: 'LC Status',
      dataIndex: 'status',
      key: 'status',
      render: (status: string) => (
        <Tag color={getStatusColor(status)}>{status}</Tag>
      ),
    },
    {
      title: 'Workflow Progress',
      key: 'progress',
      render: (_: any, record: LCStatus) => {
        const progress = getPaymentProgress(record);
        return (
          <Progress
            percent={progress}
            size="small"
            status={progress === 100 ? 'success' : 'active'}
          />
        );
      },
    },
    {
      title: 'Messages',
      key: 'messages',
      render: (_: any, record: LCStatus) => (
        <Space>
          <Tag color="blue">{record.messages.length} messages</Tag>
          {record.messages.some(m => m.messageType === 'MT750') && (
            <Tag color="red">Has Discrepancy</Tag>
          )}
        </Space>
      ),
    },
    {
      title: 'Issued',
      dataIndex: 'issuedDate',
      key: 'issuedDate',
      render: (date: string) => date ? dayjs(date).format('YYYY-MM-DD') : '-',
    },
    {
      title: 'Expires',
      dataIndex: 'expiryDate',
      key: 'expiryDate',
      render: (date: string) => {
        if (!date) return '-';
        const daysLeft = dayjs(date).diff(dayjs(), 'days');
        return (
          <Tooltip title={`${daysLeft} days remaining`}>
            <span style={{ color: daysLeft < 30 ? '#ff4d4f' : '#000' }}>
              {dayjs(date).format('YYYY-MM-DD')}
            </span>
          </Tooltip>
        );
      },
    },
    {
      title: 'Actions',
      key: 'actions',
      render: (_: any, record: LCStatus) => (
        <Button
          type="link"
          icon={<EyeOutlined />}
          onClick={() => viewLCDetails(record)}
        >
          View Details
        </Button>
      ),
    },
  ];

  return (
    <div style={{ padding: '24px' }}>
      <Card
        title={
          <Space>
            <BankOutlined />
            <span>Letters of Credit & Payments</span>
          </Space>
        }
        extra={
          <Button
            icon={<ReloadOutlined />}
            onClick={async () => {
              await Promise.all([loadLCStatuses(), onRefresh?.()]);
            }}
            loading={loading}
          >
            Refresh
          </Button>
        }
      >
        {lcStatuses.length === 0 && (
          <Alert
            message="No LCs yet"
            description="Letters of Credit will appear here once issued by your bank."
            type="info"
            showIcon
            style={{ marginBottom: 16 }}
          />
        )}

        {/* Filters */}
        <Space style={{ marginBottom: 16 }}>
          <Input
            placeholder="Search LC Number"
            prefix={<SearchOutlined />}
            value={searchText}
            onChange={(e) => setSearchText(e.target.value)}
            style={{ width: 250 }}
            allowClear
          />
          <Select
            value={statusFilter}
            onChange={setStatusFilter}
            style={{ width: 150 }}
          >
            <Option value="all">All Status</Option>
            <Option value="REQUESTED">Requested</Option>
            <Option value="APPROVED">Approved</Option>
            <Option value="ISSUED">Issued</Option>
            <Option value="FOREX_ALLOCATED">Forex Allocated</Option>
            <Option value="AMENDED">Amended</Option>
            <Option value="UTILIZED">Utilized</Option>
            <Option value="PAYMENT_RELEASED">Payment Released</Option>
            <Option value="SETTLED">Settled</Option>
            <Option value="REJECTED">Rejected</Option>
            <Option value="EXPIRED">Expired</Option>
          </Select>
        </Space>

        {/* LC Table */}
        <Table
          columns={columns}
          dataSource={filteredLCs}
          rowKey="lcId"
          loading={loading}
          pagination={{
            pageSize: 10,
            showSizeChanger: true,
            showTotal: (total) => `Total ${total} LCs`,
          }}
        />
      </Card>

      {/* LC Detail Modal */}
      <Modal
        title={`LC Details: ${selectedLC?.lcNumber}`}
        open={detailModalVisible}
        onCancel={() => setDetailModalVisible(false)}
        width={900}
        footer={[
          <Button key="close" onClick={() => setDetailModalVisible(false)}>
            Close
          </Button>,
        ]}
      >
        {selectedLC && (
          <Tabs defaultActiveKey="overview">
            <TabPane tab="Overview" key="overview">
              <Descriptions bordered column={2}>
                <Descriptions.Item label="LC Number" span={2}>
                  <strong>{selectedLC.lcNumber}</strong>
                </Descriptions.Item>
                <Descriptions.Item label="Amount">
                  {selectedLC.currency} {selectedLC.amount.toLocaleString()}
                </Descriptions.Item>
                <Descriptions.Item label="Status">
                  <Tag color={getStatusColor(selectedLC.status)}>
                    {selectedLC.status}
                  </Tag>
                </Descriptions.Item>
                <Descriptions.Item label="Issued Date">
                  {selectedLC.issuedDate 
                    ? dayjs(selectedLC.issuedDate).format('YYYY-MM-DD')
                    : '-'}
                </Descriptions.Item>
                <Descriptions.Item label="Expiry Date">
                  {selectedLC.expiryDate 
                    ? dayjs(selectedLC.expiryDate).format('YYYY-MM-DD')
                    : '-'}
                </Descriptions.Item>
              </Descriptions>

              <div style={{ marginTop: 16 }}>
                <strong>Workflow Progress:</strong>
                <Progress
                  percent={getPaymentProgress(selectedLC)}
                  status={getPaymentProgress(selectedLC) === 100 ? 'success' : 'active'}
                  style={{ marginTop: 8 }}
                />
              </div>
            </TabPane>

            <TabPane tab={`SWIFT Messages (${selectedLC.messages.length})`} key="messages">
              {selectedLC.messages.length === 0 ? (
                <Empty description="No SWIFT messages yet" />
              ) : (
                <Table
                  dataSource={selectedLC.messages}
                  rowKey="messageId"
                  pagination={false}
                  columns={[
                    {
                      title: 'Type',
                      dataIndex: 'messageType',
                      key: 'messageType',
                      render: (type: string) => (
                        <Tag color={getMessageTypeColor(type)}>{type}</Tag>
                      ),
                    },
                    {
                      title: 'Reference',
                      dataIndex: 'swiftReference',
                      key: 'swiftReference',
                    },
                    {
                      title: 'Status',
                      dataIndex: 'status',
                      key: 'status',
                      render: (status: string, record: SWIFTMessage) => (
                        <Space size={4} wrap>
                          <Tag>{status}</Tag>
                          {String(record.receivedBy || '').startsWith('SIMULATED_BUYER_BANK:') && (
                            <Tooltip title={String(record.processedBy || '').startsWith('SIMULATED_BANK_PROCESSOR:')
                              ? 'This is a legacy full-exchange simulation. The ledger statuses do not prove SWIFT transmission or funds settlement.'
                              : 'Only the buyer-bank acknowledgement was simulated. This is not a SWIFT network receipt or proof that funds were credited or settled.'}>
                              <Tag color="orange">{String(record.processedBy || '').startsWith('SIMULATED_BANK_PROCESSOR:') ? 'Legacy simulated exchange' : 'Simulated buyer-bank ACK'}</Tag>
                            </Tooltip>
                          )}
                        </Space>
                      ),
                    },
                    {
                      title: 'Date',
                      key: 'date',
                      render: (_: any, record: SWIFTMessage) => {
                        const date = record.sentDate || record.receivedDate || record.createdAt;
                        return dayjs(date).format('YYYY-MM-DD HH:mm');
                      },
                    },
                  ]}
                />
              )}
            </TabPane>

            <TabPane tab="Timeline" key="timeline">
              <Timeline>
                {selectedLC.messages
                  .sort((a, b) => 
                    new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()
                  )
                  .map((msg) => (
                    <Timeline.Item
                      key={msg.messageId}
                      color={msg.messageType === 'MT750' ? 'red' : 'green'}
                      dot={
                        msg.messageType === 'MT750' ? undefined : <CheckCircleOutlined />
                      }
                    >
                      <strong>{msg.messageType}</strong> - {msg.swiftReference}
                      <br />
                      <small style={{ color: '#999' }}>
                        {dayjs(msg.createdAt).format('YYYY-MM-DD HH:mm')}
                        {' '}({dayjs(msg.createdAt).fromNow()})
                      </small>
                    </Timeline.Item>
                  ))}
              </Timeline>
            </TabPane>

            <TabPane tab="📄 Documents & Signatures" key="documents">
              <Alert
                message="Document signature and ledger proof"
                description="Review each document's signature, signer certificate trust, and Fabric transaction status below. A transaction ID alone does not establish verification."
                type="info"
                showIcon
                style={{ marginBottom: 16 }}
              />
              <BlockchainSignatureVerification
                entityType="LC"
                entityId={selectedLC.lcId}
              />
            </TabPane>

            <TabPane tab="🔐 Blockchain Verification" key="blockchain">
              <Alert
                message="Blockchain-Verified Signatures"
                description="Ledger proof is shown when the corresponding Fabric transaction is found. Verification checks the block validation code, creator and endorser signatures, and certificate trust against configured consortium MSP roots."
                type="success"
                showIcon
                style={{ marginBottom: 16 }}
              />
              <div style={{ 
                padding: '16px', 
                backgroundColor: '#f5f5f5', 
                borderRadius: '4px',
                marginBottom: '16px'
              }}>
                <div style={{ marginBottom: '8px' }}>
                  <strong>🔗 Blockchain Network:</strong> Hyperledger Fabric
                </div>
                <div style={{ marginBottom: '8px' }}>
                  <strong>📜 Channel:</strong> coffeechannel
                </div>
                <div style={{ marginBottom: '8px' }}>
                  <strong>🏢 Consortium Members:</strong> NBE, Banks, ECTA, ECX, Customs, Shipping
                </div>
                <div>
                  <strong>📋 LC ID on Blockchain:</strong> 
                  <code style={{ 
                    marginLeft: '8px', 
                    padding: '2px 6px', 
                    backgroundColor: '#fff',
                    borderRadius: '2px',
                    fontFamily: 'monospace'
                  }}>
                    {selectedLC.lcId}
                  </code>
                </div>
              </div>
              
              {/* Note about signature verification */}
              <Alert
                message="Document Signature Verification"
                description={
                  <div>
                    To view cryptographic signatures for documents attached to this LC:
                    <ol style={{ marginTop: '8px', marginBottom: 0 }}>
                      <li>Go to the <strong>Documents</strong> tab above</li>
                      <li>Click <strong>View Document</strong> for any document</li>
                      <li>Check the <strong>Blockchain Signatures</strong> section</li>
                    </ol>
                    Each signature includes:
                    <ul style={{ marginTop: '8px', marginBottom: 0 }}>
                      <li>✅ X.509 Certificate Details (Organization, Common Name, Serial Number)</li>
                      <li>✅ Blockchain Transaction ID (immutable proof)</li>
                      <li>✅ Cryptographic Fingerprint (SHA-256 hash)</li>
                      <li>✅ Timestamp & Signer Identity</li>
                    </ul>
                  </div>
                }
                type="info"
                showIcon
                style={{ marginTop: 16 }}
              />
            </TabPane>
          </Tabs>
        )}
      </Modal>

    </div>
  );
};

export default SWIFTMessagesView;
