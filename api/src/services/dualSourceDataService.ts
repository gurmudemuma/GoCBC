// Ethiopian Coffee Export Consortium Blockchain System (CECBS)
// Dual Source Data Service - Fetch from BOTH CouchDB and PostgreSQL

import { FabricService } from './fabricService';
import { DatabaseService } from './databaseService';
import { logger } from '../utils/logger';

export interface DataSourceStats {
  couchdbCount: number;
  postgresCount: number;
  totalCount: number;
  source: 'couchdb' | 'postgres' | 'both';
  authoritativeSource: 'fabric';
  ledgerAvailable: true;
  mirrorOnlyCount: number;
  mergedData: any[];
}

export class DualSourceDataService {
  private static instance: DualSourceDataService;
  private fabricService: FabricService;
  private dbService: DatabaseService;

  private constructor() {
    this.fabricService = FabricService.getInstance();
    this.dbService = DatabaseService.getInstance();
  }

  public static getInstance(): DualSourceDataService {
    if (!DualSourceDataService.instance) {
      DualSourceDataService.instance = new DualSourceDataService();
    }
    return DualSourceDataService.instance;
  }

  /**
   * Fetch Letters of Credit from BOTH CouchDB and PostgreSQL
   */
  public async getLettersOfCredit(): Promise<DataSourceStats> {
    const couchdbData: any[] = [];
    const postgresData: any[] = [];

    // 1. Fetch from CouchDB (blockchain state)
    try {
      const result = await this.fabricService.queryChaincode('QueryAllLCs', []);
      if (!result.success) {
        throw new Error(result.error || 'Ledger query failed');
      }
      if (result.data) {
        if (Array.isArray(result.data)) {
          couchdbData.push(...result.data);
        } else {
          couchdbData.push(result.data);
        }
      }
      logger.info(`[DUAL-SOURCE] CouchDB LCs: ${couchdbData.length}`);
    } catch (error) {
      logger.error('[DUAL-SOURCE] Failed to fetch authoritative LCs from Fabric:', error);
      throw new Error(`Could not fetch authoritative letters of credit from Fabric: ${error instanceof Error ? error.message : String(error)}`);
    }

    // 2. Fetch from PostgreSQL (application database)
    try {
      const rows = await this.dbService.all(`
        SELECT * FROM letters_of_credit 
        ORDER BY created_at DESC
      `);
      postgresData.push(...rows);
      logger.info(`[DUAL-SOURCE] PostgreSQL LCs: ${postgresData.length}`);
    } catch (error) {
      logger.warn('[DUAL-SOURCE] Failed to fetch LCs from PostgreSQL:', error);
    }

    // 3. Merge and deduplicate
    const merged = this.mergeByKey(couchdbData, postgresData, 'lcId', 'lc_id');

    return {
      couchdbCount: couchdbData.length,
      postgresCount: postgresData.length,
      totalCount: merged.length,
      source: couchdbData.length > 0 && postgresData.length > 0 ? 'both' : 
              couchdbData.length > 0 ? 'couchdb' : 'postgres',
      authoritativeSource: 'fabric',
      ledgerAvailable: true,
      mirrorOnlyCount: this.countMirrorOnly(couchdbData, postgresData, 'lcId', 'lc_id'),
      mergedData: merged
    };
  }

  /**
   * Fetch Advance Payments from BOTH sources
   */
  public async getAdvancePayments(): Promise<DataSourceStats> {
    const couchdbData: any[] = [];
    const postgresData: any[] = [];

    // 1. Fetch from CouchDB
    try {
      const result = await this.fabricService.queryChaincode('QueryAllAdvancePayments', []);
      if (!result.success) {
        throw new Error(result.error || 'Ledger query failed');
      }
      if (result.data) {
        if (Array.isArray(result.data)) {
          couchdbData.push(...result.data);
        } else {
          couchdbData.push(result.data);
        }
      }
      logger.info(`[DUAL-SOURCE] CouchDB Advance Payments: ${couchdbData.length}`);
    } catch (error) {
      logger.error('[DUAL-SOURCE] Failed to fetch authoritative advance payments from Fabric:', error);
      throw new Error(`Could not fetch authoritative advance payments from Fabric: ${error instanceof Error ? error.message : String(error)}`);
    }

    // 2. Fetch from PostgreSQL
    try {
      const rows = await this.dbService.all(`
        SELECT * FROM advance_payments 
        ORDER BY created_at DESC
      `);
      postgresData.push(...rows);
      logger.info(`[DUAL-SOURCE] PostgreSQL Advance Payments: ${postgresData.length}`);
    } catch (error) {
      logger.warn('[DUAL-SOURCE] Failed to fetch advance payments from PostgreSQL:', error);
    }

    // 3. Merge and deduplicate
    const merged = this.mergeByKey(couchdbData, postgresData, 'paymentId', 'payment_id');

    return {
      couchdbCount: couchdbData.length,
      postgresCount: postgresData.length,
      totalCount: merged.length,
      source: couchdbData.length > 0 && postgresData.length > 0 ? 'both' : 
              couchdbData.length > 0 ? 'couchdb' : 'postgres',
      authoritativeSource: 'fabric',
      ledgerAvailable: true,
      mirrorOnlyCount: this.countMirrorOnly(couchdbData, postgresData, 'paymentId', 'payment_id'),
      mergedData: merged
    };
  }

  /**
   * Fetch Payments (all settlements) from BOTH sources.
   * The generic payments list the stats endpoints need: unlike
   * getAdvancePayments / getConsignmentPayments, which cover one payment
   * method each, this merges every payment settlement — ledger rows via
   * QueryAllPayments and the `payments` Postgres mirror — keyed on
   * paymentId / payment_id, like every other dual-source list.
   */
  public async getPayments(): Promise<DataSourceStats> {
    const couchdbData: any[] = [];
    const postgresData: any[] = [];

    // 1. Fetch from CouchDB (blockchain state)
    try {
      const result = await this.fabricService.queryChaincode('QueryAllPayments', []);
      if (!result.success) {
        throw new Error(result.error || 'Ledger query failed');
      }
      if (result.data) {
        if (Array.isArray(result.data)) {
          couchdbData.push(...result.data);
        } else {
          couchdbData.push(result.data);
        }
      }
      logger.info(`[DUAL-SOURCE] CouchDB Payments: ${couchdbData.length}`);
    } catch (error) {
      logger.error('[DUAL-SOURCE] Failed to fetch authoritative payments from Fabric:', error);
      throw new Error(`Could not fetch authoritative payments from Fabric: ${error instanceof Error ? error.message : String(error)}`);
    }

    // 2. Fetch from PostgreSQL (application database)
    try {
      const rows = await this.dbService.all(`
        SELECT * FROM payments 
        ORDER BY created_at DESC
      `);
      postgresData.push(...rows);
      logger.info(`[DUAL-SOURCE] PostgreSQL Payments: ${postgresData.length}`);
    } catch (error) {
      logger.warn('[DUAL-SOURCE] Failed to fetch payments from PostgreSQL:', error);
    }

    // 3. Merge and deduplicate
    const merged = this.mergeByKey(couchdbData, postgresData, 'paymentId', 'payment_id');

    return {
      couchdbCount: couchdbData.length,
      postgresCount: postgresData.length,
      totalCount: merged.length,
      source: couchdbData.length > 0 && postgresData.length > 0 ? 'both' : 
              couchdbData.length > 0 ? 'couchdb' : 'postgres',
      authoritativeSource: 'fabric',
      ledgerAvailable: true,
      mirrorOnlyCount: this.countMirrorOnly(couchdbData, postgresData, 'paymentId', 'payment_id'),
      mergedData: merged
    };
  }

  /**
   * Fetch Consignment Payments from BOTH sources
   */
  public async getConsignmentPayments(): Promise<DataSourceStats> {
    const couchdbData: any[] = [];
    const postgresData: any[] = [];

    // 1. Fetch from CouchDB
    try {
      const result = await this.fabricService.queryChaincode('QueryAllConsignments', []);
      if (!result.success) {
        throw new Error(result.error || 'Ledger query failed');
      }
      if (result.data) {
        if (Array.isArray(result.data)) {
          couchdbData.push(...result.data);
        } else {
          couchdbData.push(result.data);
        }
      }
      logger.info(`[DUAL-SOURCE] CouchDB Consignments: ${couchdbData.length}`);
    } catch (error) {
      logger.error('[DUAL-SOURCE] Failed to fetch authoritative consignments from Fabric:', error);
      throw new Error(`Could not fetch authoritative consignments from Fabric: ${error instanceof Error ? error.message : String(error)}`);
    }

    // 2. Fetch from PostgreSQL
    try {
      const rows = await this.dbService.all(`
        SELECT * FROM consignment_payments 
        WHERE status = 'OUTSTANDING'
        ORDER BY created_at DESC
      `);
      postgresData.push(...rows);
      logger.info(`[DUAL-SOURCE] PostgreSQL Consignments: ${postgresData.length}`);
    } catch (error) {
      logger.warn('[DUAL-SOURCE] Failed to fetch consignments from PostgreSQL:', error);
    }

    // 3. Merge and deduplicate
    const merged = this.mergeByKey(couchdbData, postgresData, 'consignmentId', 'consignment_id');

    return {
      couchdbCount: couchdbData.length,
      postgresCount: postgresData.length,
      totalCount: merged.length,
      source: couchdbData.length > 0 && postgresData.length > 0 ? 'both' : 
              couchdbData.length > 0 ? 'couchdb' : 'postgres',
      authoritativeSource: 'fabric',
      ledgerAvailable: true,
      mirrorOnlyCount: this.countMirrorOnly(couchdbData, postgresData, 'consignmentId', 'consignment_id'),
      mergedData: merged
    };
  }

  /**
   * Fetch Documentary Collections (CAD) from BOTH sources
   */
  public async getDocumentaryCollections(): Promise<DataSourceStats> {
    const couchdbData: any[] = [];
    const postgresData: any[] = [];

    // 1. Fetch from CouchDB
    try {
      const result = await this.fabricService.queryChaincode('QueryAllCollections', []);
      if (!result.success) {
        throw new Error(result.error || 'Ledger query failed');
      }
      if (result.data) {
        if (Array.isArray(result.data)) {
          couchdbData.push(...result.data);
        } else {
          couchdbData.push(result.data);
        }
      }
      logger.info(`[DUAL-SOURCE] CouchDB Documentary Collections: ${couchdbData.length}`);
    } catch (error) {
      logger.error('[DUAL-SOURCE] Failed to fetch authoritative collections from Fabric:', error);
      throw new Error(`Could not fetch authoritative documentary collections from Fabric: ${error instanceof Error ? error.message : String(error)}`);
    }

    // 2. Fetch from PostgreSQL
    try {
      const rows = await this.dbService.all(`
        SELECT * FROM documentary_collections 
        ORDER BY created_at DESC
      `);
      postgresData.push(...rows);
      logger.info(`[DUAL-SOURCE] PostgreSQL Documentary Collections: ${postgresData.length}`);
    } catch (error) {
      logger.warn('[DUAL-SOURCE] Failed to fetch collections from PostgreSQL:', error);
    }

    // 3. Merge and deduplicate
    const merged = this.mergeByKey(couchdbData, postgresData, 'collectionId', 'collection_id');

    return {
      couchdbCount: couchdbData.length,
      postgresCount: postgresData.length,
      totalCount: merged.length,
      source: couchdbData.length > 0 && postgresData.length > 0 ? 'both' : 
              couchdbData.length > 0 ? 'couchdb' : 'postgres',
      authoritativeSource: 'fabric',
      ledgerAvailable: true,
      mirrorOnlyCount: this.countMirrorOnly(couchdbData, postgresData, 'collectionId', 'collection_id'),
      mergedData: merged
    };
  }

  /**
   * Fetch Contracts from BOTH sources
   */
  public async getContracts(): Promise<DataSourceStats> {
    const couchdbData: any[] = [];
    const postgresData: any[] = [];

    try {
      const result = await this.fabricService.queryChaincode('QueryAllContracts', []);
      if (!result.success) {
        throw new Error(result.error || 'Ledger query failed');
      }
      if (result.data) {
        if (Array.isArray(result.data)) {
          couchdbData.push(...result.data);
        } else {
          couchdbData.push(result.data);
        }
      }
    } catch (error) {
      logger.error('[DUAL-SOURCE] Failed to fetch authoritative contracts from Fabric:', error);
      throw new Error(`Could not fetch authoritative contracts from Fabric: ${error instanceof Error ? error.message : String(error)}`);
    }

    try {
      const rows = await this.dbService.all(`SELECT * FROM contracts ORDER BY created_at DESC`);
      postgresData.push(...rows);
    } catch (error) {
      logger.warn('[DUAL-SOURCE] Failed to fetch contracts from PostgreSQL:', error);
    }

    const merged = this.mergeByKey(couchdbData, postgresData, 'contractId', 'contract_id');
    return {
      couchdbCount: couchdbData.length,
      postgresCount: postgresData.length,
      totalCount: merged.length,
      source: couchdbData.length > 0 && postgresData.length > 0 ? 'both' : 
              couchdbData.length > 0 ? 'couchdb' : 'postgres',
      authoritativeSource: 'fabric',
      ledgerAvailable: true,
      mirrorOnlyCount: this.countMirrorOnly(couchdbData, postgresData, 'contractId', 'contract_id'),
      mergedData: merged
    };
  }

  /**
   * Fetch Shipments from BOTH sources
   */
  public async getShipments(): Promise<DataSourceStats> {
    const couchdbData: any[] = [];
    const postgresData: any[] = [];

    // Use CouchDB direct query (instant, no Fabric SDK timeout)
    const couchDBDirectService = require('./couchDBDirectService').default;
    
    try {
      const shipments = await couchDBDirectService.queryAllShipments();
      couchdbData.push(...shipments);
      logger.info(`[DUAL-SOURCE] ✅ Fetched ${shipments.length} shipments from blockchain (CouchDB direct)`);
    } catch (error) {
      logger.error('[DUAL-SOURCE] Failed to fetch authoritative shipments from CouchDB:', error);
      throw new Error(`Could not fetch authoritative shipments from CouchDB: ${error instanceof Error ? error.message : String(error)}`);
    }

    try {
      const rows = await this.dbService.all(`SELECT * FROM shipments ORDER BY created_at DESC`);
      postgresData.push(...rows);
    } catch (error) {
      logger.warn('[DUAL-SOURCE] Failed to fetch shipments from PostgreSQL:', error);
    }

    const merged = this.mergeByKey(couchdbData, postgresData, 'shipmentId', 'shipment_id');
    return {
      couchdbCount: couchdbData.length,
      postgresCount: postgresData.length,
      totalCount: merged.length,
      source: couchdbData.length > 0 && postgresData.length > 0 ? 'both' : 
              couchdbData.length > 0 ? 'couchdb' : 'postgres',
      authoritativeSource: 'fabric',
      ledgerAvailable: true,
      mirrorOnlyCount: this.countMirrorOnly(couchdbData, postgresData, 'shipmentId', 'shipment_id'),
      mergedData: merged
    };
  }

  /**
   * Fetch Forex Allocations from BOTH sources
   */
  public async getForexAllocations(): Promise<DataSourceStats> {
    const couchdbData: any[] = [];
    const postgresData: any[] = [];

    try {
      const result = await this.fabricService.queryChaincode('QueryAllForex', []);
      if (!result.success) {
        throw new Error(result.error || 'Ledger query failed');
      }
      if (result.data) {
        if (Array.isArray(result.data)) {
          couchdbData.push(...result.data);
        } else {
          couchdbData.push(result.data);
        }
      }
    } catch (error) {
      logger.error('[DUAL-SOURCE] Failed to fetch authoritative forex from Fabric:', error);
      throw new Error(`Could not fetch authoritative forex allocations from Fabric: ${error instanceof Error ? error.message : String(error)}`);
    }

    try {
      const rows = await this.dbService.all(`SELECT * FROM forex_allocations ORDER BY created_at DESC`);
      postgresData.push(...rows);
    } catch (error) {
      logger.warn('[DUAL-SOURCE] Failed to fetch forex from PostgreSQL:', error);
    }

    const merged = this.mergeByKey(couchdbData, postgresData, 'forexId', 'forex_id');
    return {
      couchdbCount: couchdbData.length,
      postgresCount: postgresData.length,
      totalCount: merged.length,
      source: couchdbData.length > 0 && postgresData.length > 0 ? 'both' : 
              couchdbData.length > 0 ? 'couchdb' : 'postgres',
      authoritativeSource: 'fabric',
      ledgerAvailable: true,
      mirrorOnlyCount: this.countMirrorOnly(couchdbData, postgresData, 'forexId', 'forex_id'),
      mergedData: merged
    };
  }

  /**
   * Fetch Customs Declarations from BOTH sources
   */
  public async getCustomsDeclarations(): Promise<DataSourceStats> {
    const couchdbData: any[] = [];
    const postgresData: any[] = [];

    try {
      const result = await this.fabricService.queryChaincode('QueryAllCustomsDeclarations', []);
      if (!result.success) {
        throw new Error(result.error || 'Ledger query failed');
      }
      if (result.data) {
        if (Array.isArray(result.data)) {
          couchdbData.push(...result.data);
        } else {
          couchdbData.push(result.data);
        }
      }
    } catch (error) {
      logger.error('[DUAL-SOURCE] Failed to fetch authoritative customs declarations from Fabric:', error);
      throw new Error(`Could not fetch authoritative customs declarations from Fabric: ${error instanceof Error ? error.message : String(error)}`);
    }

    try {
      const rows = await this.dbService.all(`SELECT * FROM customs_declarations ORDER BY created_at DESC`);
      postgresData.push(...rows);
    } catch (error) {
      logger.warn('[DUAL-SOURCE] Failed to fetch customs declarations from PostgreSQL:', error);
    }

    const merged = this.mergeByKey(couchdbData, postgresData, 'declarationId', 'declaration_id');
    return {
      couchdbCount: couchdbData.length,
      postgresCount: postgresData.length,
      totalCount: merged.length,
      source: couchdbData.length > 0 && postgresData.length > 0 ? 'both' : 
              couchdbData.length > 0 ? 'couchdb' : 'postgres',
      authoritativeSource: 'fabric',
      ledgerAvailable: true,
      mirrorOnlyCount: this.countMirrorOnly(couchdbData, postgresData, 'declarationId', 'declaration_id'),
      mergedData: merged
    };
  }

  /**
   * Fetch ECX Lots from BOTH sources
   */
  public async getECXLots(): Promise<DataSourceStats> {
    const couchdbData: any[] = [];
    const postgresData: any[] = [];

    try {
      const result = await this.fabricService.queryChaincode('QueryAllECXLots', []);
      if (!result.success) {
        throw new Error(result.error || 'Ledger query failed');
      }
      if (result.data) {
        if (Array.isArray(result.data)) {
          couchdbData.push(...result.data);
        } else {
          couchdbData.push(result.data);
        }
      }
    } catch (error) {
      logger.error('[DUAL-SOURCE] Failed to fetch authoritative ECX lots from Fabric:', error);
      throw new Error(`Could not fetch authoritative ECX lots from Fabric: ${error instanceof Error ? error.message : String(error)}`);
    }

    try {
      const rows = await this.dbService.all(`SELECT * FROM ecx_lots ORDER BY created_at DESC`);
      postgresData.push(...rows);
    } catch (error) {
      logger.warn('[DUAL-SOURCE] Failed to fetch ECX lots from PostgreSQL:', error);
    }

    const merged = this.mergeByKey(couchdbData, postgresData, 'lotNumber', 'lot_number');
    return {
      couchdbCount: couchdbData.length,
      postgresCount: postgresData.length,
      totalCount: merged.length,
      source: couchdbData.length > 0 && postgresData.length > 0 ? 'both' : 
              couchdbData.length > 0 ? 'couchdb' : 'postgres',
      authoritativeSource: 'fabric',
      ledgerAvailable: true,
      mirrorOnlyCount: this.countMirrorOnly(couchdbData, postgresData, 'lotNumber', 'lot_number'),
      mergedData: merged
    };
  }

  /**
   * Fetch Exporters from BOTH sources
   */
  public async getExporters(): Promise<DataSourceStats> {
    const couchdbData: any[] = [];
    const postgresData: any[] = [];

    try {
      const result = await this.fabricService.queryChaincode('QueryAllExporters', []);
      if (!result.success) {
        throw new Error(result.error || 'Ledger query failed');
      }
      if (result.data) {
        if (Array.isArray(result.data)) {
          couchdbData.push(...result.data);
        } else {
          couchdbData.push(result.data);
        }
      }
    } catch (error) {
      logger.error('[DUAL-SOURCE] Failed to fetch authoritative exporters from Fabric:', error);
      throw new Error(`Could not fetch authoritative exporters from Fabric: ${error instanceof Error ? error.message : String(error)}`);
    }

    try {
      const rows = await this.dbService.all(`SELECT * FROM exporters ORDER BY created_at DESC`);
      postgresData.push(...rows);
    } catch (error) {
      logger.warn('[DUAL-SOURCE] Failed to fetch exporters from PostgreSQL:', error);
    }

    const merged = this.mergeByKey(couchdbData, postgresData, 'exporterId', 'exporter_id');
    return {
      couchdbCount: couchdbData.length,
      postgresCount: postgresData.length,
      totalCount: merged.length,
      source: couchdbData.length > 0 && postgresData.length > 0 ? 'both' : 
              couchdbData.length > 0 ? 'couchdb' : 'postgres',
      authoritativeSource: 'fabric',
      ledgerAvailable: true,
      mirrorOnlyCount: this.countMirrorOnly(couchdbData, postgresData, 'exporterId', 'exporter_id'),
      mergedData: merged
    };
  }

  /**
   * Get Bank Portal Statistics from BOTH sources
   */
  public async getBankPortalStats(): Promise<{
    lc: DataSourceStats;
    documentaryCollection: DataSourceStats;
    advancePayment: DataSourceStats;
    consignment: DataSourceStats;
  }> {
    const [lc, documentaryCollection, advancePayment, consignment] = await Promise.all([
      this.getLettersOfCredit(),
      this.getDocumentaryCollections(),
      this.getAdvancePayments(),
      this.getConsignmentPayments()
    ]);

    logger.info('[DUAL-SOURCE] Bank Portal Stats:', {
      lc: { couchdb: lc.couchdbCount, postgres: lc.postgresCount, total: lc.totalCount },
      documentaryCollection: { couchdb: documentaryCollection.couchdbCount, postgres: documentaryCollection.postgresCount, total: documentaryCollection.totalCount },
      advancePayment: { couchdb: advancePayment.couchdbCount, postgres: advancePayment.postgresCount, total: advancePayment.totalCount },
      consignment: { couchdb: consignment.couchdbCount, postgres: consignment.postgresCount, total: consignment.totalCount }
    });

    return { lc, documentaryCollection, advancePayment, consignment };
  }

  /**
   * Get Exporter Portal Statistics from BOTH sources
   */
  public async getExporterPortalStats(): Promise<{
    contracts: DataSourceStats;
    shipments: DataSourceStats;
    lc: DataSourceStats;
    forex: DataSourceStats;
  }> {
    const [contracts, shipments, lc, forex] = await Promise.all([
      this.getContracts(),
      this.getShipments(),
      this.getLettersOfCredit(),
      this.getForexAllocations()
    ]);

    return { contracts, shipments, lc, forex };
  }

  /**
   * Get NBE Portal Statistics from BOTH sources
   */
  public async getNBEPortalStats(): Promise<{
    forex: DataSourceStats;
    lc: DataSourceStats;
    contracts: DataSourceStats;
  }> {
    const [forex, lc, contracts] = await Promise.all([
      this.getForexAllocations(),
      this.getLettersOfCredit(),
      this.getContracts()
    ]);

    return { forex, lc, contracts };
  }

  /**
   * Get Customs Portal Statistics from BOTH sources
   */
  public async getCustomsPortalStats(): Promise<{
    declarations: DataSourceStats;
    shipments: DataSourceStats;
  }> {
    const [declarations, shipments] = await Promise.all([
      this.getCustomsDeclarations(),
      this.getShipments()
    ]);

    return { declarations, shipments };
  }

  /**
   * Get ECX Portal Statistics from BOTH sources
   */
  public async getECXPortalStats(): Promise<{
    lots: DataSourceStats;
    contracts: DataSourceStats;
  }> {
    const [lots, contracts] = await Promise.all([
      this.getECXLots(),
      this.getContracts()
    ]);

    return { lots, contracts };
  }

  /**
   * Get ECTA Portal Statistics from BOTH sources
   */
  public async getECTAPortalStats(): Promise<{
    exporters: DataSourceStats;
    contracts: DataSourceStats;
    shipments: DataSourceStats;
    ecxLots: DataSourceStats;
  }> {
    const [exporters, contracts, shipments, ecxLots] = await Promise.all([
      this.getExporters(),
      this.getContracts(),
      this.getShipments(),
      this.getECXLots()
    ]);

    return { exporters, contracts, shipments, ecxLots };
  }

  /**
   * Get Shipping Portal Statistics from BOTH sources
   */
  public async getShippingPortalStats(): Promise<{
    shipments: DataSourceStats;
  }> {
    const shipments = await this.getShipments();
    return { shipments };
  }

  private countMirrorOnly(
    ledgerArray: any[],
    postgresArray: any[],
    ledgerKey: string,
    postgresKey: string,
  ): number {
    const ledgerKeys = new Set(ledgerArray
      .map((item) => item[ledgerKey] || item.Key || item.key)
      .filter(Boolean)
      .map(String));
    return postgresArray.filter((item) => {
      const key = item[postgresKey] || item[ledgerKey];
      return key && !ledgerKeys.has(String(key));
    }).length;
  }

  /**
   * Return only ledger records as consortium state. PostgreSQL may enrich
   * metadata for matching IDs, but must never override ledger fields or
   * introduce a mirror-only row into the authoritative result.
   */
  private mergeByKey(
    couchdbArray: any[], 
    postgresArray: any[], 
    couchdbKey: string, 
    postgresKey: string
  ): any[] {
    const mirrorKeys = new Set(postgresArray
      .map((item) => item[postgresKey] || item[couchdbKey])
      .filter(Boolean)
      .map(String));
    return couchdbArray.map((item) => {
      const key = item[couchdbKey] || item.Key || item.key;
      return {
        ...item,
        _source: key && mirrorKeys.has(String(key)) ? 'both' : 'couchdb',
      };
    });
  }
}

export default DualSourceDataService;
