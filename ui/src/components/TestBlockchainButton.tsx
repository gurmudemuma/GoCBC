/**
 * Test Blockchain Data Button
 * 
 * Add this to any portal to test direct blockchain access
 * 
 * Usage in NBEPortal.tsx or BanksPortal.tsx:
 * import { TestBlockchainButton } from '@/components/TestBlockchainButton';
 * 
 * Then add: <TestBlockchainButton />
 */

import React, { useState } from 'react';
import { Dialog, DialogTitle, DialogContent, DialogActions, Typography, Box, Alert } from '@mui/material';
import { PendingClockButton as Button } from '@/components/common/PendingClockButton';
import { Science } from '@mui/icons-material';
import { apiFetch } from '@/config/api.config';
import logger from '../utils/logger';

interface ForexData {
  forexId: string;
  status: string;
  requestedAmount: number;
  allocatedAmount: number;
  currency: string;
  exporterId: string;
  lcId: string;
}

export const TestBlockchainButton: React.FC = () => {
  const [open, setOpen] = useState(false);
  const [testing, setTesting] = useState(false);
  const [result, setResult] = useState<{ success: boolean; data?: ForexData[]; error?: string } | null>(null);

  const testBlockchainAccess = async () => {
    setTesting(true);
    setResult(null);

    try {
      logger.debug('🧪 Testing authenticated blockchain API access...');
      const response = await apiFetch('/banking/forex');

      if (!response.ok) {
        throw new Error(`API request failed: ${response.status} ${response.statusText}`);
      }

      const payload: {
        success?: boolean;
        data?: ForexData[];
        error?: string | { message?: string };
      } = await response.json();
      if (!payload.success || !Array.isArray(payload.data)) {
        const message = typeof payload.error === 'string' ? payload.error : payload.error?.message;
        throw new Error(message || 'The API returned an invalid forex response');
      }

      const forexData = payload.data;

      logger.debug(`✅ Found ${forexData.length} forex records from blockchain:`, forexData);
      
      setResult({
        success: true,
        data: forexData
      });
      
    } catch (error: any) {
      logger.error('❌ Blockchain test failed:', error);
      setResult({
        success: false,
        error: error.message
      });
    } finally {
      setTesting(false);
    }
  };

  return (
    <>
      <Button
        variant="outlined"
        color="secondary"
        startIcon={<Science />}
        onClick={() => {
          setOpen(true);
          return testBlockchainAccess();
        }}
        sx={{ ml: 2 }}
      >
        Test Blockchain
      </Button>

      <Dialog open={open} onClose={() => setOpen(false)} maxWidth="md" fullWidth>
        <DialogTitle>
          🔗 Authenticated Blockchain API Test
        </DialogTitle>
        <DialogContent>
          {testing && (
            <Alert severity="info">
              Testing the authenticated API connection to Hyperledger Fabric data...
            </Alert>
          )}

          {result && result.success && (
            <Box>
              <Alert severity="success" sx={{ mb: 2 }}>
                ✅ Successfully queried blockchain data through the API!
                <br />
                Found {result.data?.length || 0} forex records
              </Alert>

              {result.data && result.data.length > 0 && (
                <Box sx={{ mt: 2 }}>
                  <Typography variant="h6" gutterBottom>
                    Forex Records:
                  </Typography>
                  {result.data.map((forex, index) => (
                    <Box
                      key={forex.forexId}
                      sx={{
                        p: 2,
                        mb: 1,
                        border: '1px solid #ddd',
                        borderRadius: 1,
                        backgroundColor: '#f9f9f9'
                      }}
                    >
                      <Typography variant="body2">
                        <strong>{index + 1}. {forex.forexId}</strong>
                      </Typography>
                      <Typography variant="body2" color="text.secondary">
                        Status: {forex.status} | 
                        Exporter: {forex.exporterId} | 
                        Requested: ${forex.requestedAmount?.toLocaleString()} {forex.currency}
                      </Typography>
                      <Typography variant="body2" color="text.secondary">
                        Allocated: ${forex.allocatedAmount?.toLocaleString()} | 
                        LC: {forex.lcId}
                      </Typography>
                    </Box>
                  ))}
                </Box>
              )}

              {result.data && result.data.length === 0 && (
                <Alert severity="warning" sx={{ mt: 2 }}>
                  No forex records found in blockchain. Create a forex allocation first.
                </Alert>
              )}
            </Box>
          )}

          {result && !result.success && (
            <Alert severity="error">
              ❌ Request failed: {result.error}
              <br /><br />
              Check that you are signed in and the API is available.
            </Alert>
          )}
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setOpen(false)}>Close</Button>
          <Button onClick={testBlockchainAccess} disabled={testing} variant="contained">
            Test Again
          </Button>
        </DialogActions>
      </Dialog>
    </>
  );
};
