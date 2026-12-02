// Ethiopian Coffee Export Consortium Blockchain System (CECBS)
// Shipping Management Routes - Complete shipping lifecycle tracking

import { Router, Request, Response } from 'express';
import { body, param, validationResult } from 'express-validator';
import { authMiddleware, requireRole } from '../middleware/auth';
import { DatabaseService } from '../services/databaseService';
import { FabricService } from '../services/fabricService';
import { ShipmentService } from '../services/shipmentService';
import { logger } from '../utils/logger';
import { logAuditBestEffort } from '../utils/auditBestEffort';
import notificationService from '../services/notificationService';

const router = Router();
const dbService = DatabaseService.getInstance();
const fabricService = FabricService.getInstance();
const shipmentService = ShipmentService.getInstance();

// Persisted officer decisions used to keep each Shipping Portal stage
// visible after the shipment moves to its next lifecycle status.
router.get('/stage-history', authMiddleware, requireRole('SHIPPING', 'SHIPPING_ADMIN'), async (_req: Request, res: Response) => {
  try {
    const actions = [
      'BOOK_FREIGHT', 'START_LAND_TRANSPORT', 'ARRIVE_AT_PORT', 'STUFF_CONTAINER',
      'LOAD_ON_VESSEL', 'RECORD_VESSEL_LOADING', 'DEPART_FROM_PORT',
      'RECORD_VESSEL_DEPARTURE', 'UPDATE_TO_IN_TRANSIT', 'PICKUP',
      'ARRIVE_AT_DESTINATION', 'COMPLETE_DELIVERY', 'CONFIRM_DELIVERY',
      'RECORD_BILL_OF_LADING', 'RECORD_SHIPPING_DETAILS', 'REJECT_ACTION',
    ];
    const rows = await dbService.all(
      `SELECT entity_id, action, old_value, new_value, reason, metadata,
              performed_by, COALESCE(created_at, "timestamp") AS occurred_at
         FROM audit_trail
        WHERE UPPER(entity_type) = 'SHIPMENT'
          AND UPPER(action) = ANY($1::text[])
        ORDER BY COALESCE(created_at, "timestamp") ASC, id ASC`,
      [actions]
    );

    res.json({
      success: true,
      data: rows.map((row: any) => ({
        shipmentId: row.entity_id,
        action: row.action,
        oldValue: row.old_value,
        newValue: row.new_value,
        reason: row.reason,
        metadata: row.metadata || {},
        performedBy: row.performed_by,
        timestamp: row.occurred_at,
      })),
      timestamp: new Date().toISOString(),
    });
  } catch (error: any) {
    logger.error('[SHIPPING] Could not load stage action history:', error);
    res.status(500).json({
      success: false,
      error: { code: 'HISTORY_LOAD_FAILED', message: 'Could not load completed or rejected shipping actions' },
      timestamp: new Date().toISOString(),
    });
  }
});

// Validation middleware
const validateRequest = (req: Request, res: Response, next: any) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(400).json({
      success: false,
      error: { code: 'VALIDATION_ERROR', message: 'Invalid input data', details: errors.array() },
      timestamp: new Date().toISOString()
    });
  }
  next();
};

/**
 * GET /api/v1/shipping/shipments
 * Get all shipments with optional status filtering
 */
router.get('/shipments', authMiddleware, async (req: Request, res: Response) => {
  try {
    const { status } = req.query;
    logger.info(`[SHIPPING] Fetching shipments${status ? ` with status: ${status}` : ''}...`);

    let query = `
      SELECT 
        s.*,
        c.exporter_id,
        c.buyer_id,
        c.quantity as contract_quantity,
        c.coffee_type
      FROM shipments s
      LEFT JOIN contracts c ON s.contract_id = c.contract_id
      WHERE 1=1
    `;

    const params: any[] = [];

    if (status) {
      query += ` AND s.status = $1`;
      params.push(status);
    }

    query += ` ORDER BY s.created_at DESC`;

    const shipments = await dbService.all(query, params);

    const normalizedShipments = shipments.map((shipment: any) => ({
      shipmentId: shipment.shipment_id,
      contractId: shipment.contract_id,
      exporterId: shipment.exporter_id,
      buyerId: shipment.buyer_id,
      status: shipment.status,
      origin: shipment.origin || 'ADDIS_ABABA',
      destination: shipment.destination || 'DJIBOUTI',
      // The booking form consumes the saved port under an explicit port
      // field. Older shipping workflow rows stored the entered discharge
      // port in `destination`, so expose both the canonical field and the
      // original value instead of making the UI infer it from the country.
      portOfLoading: shipment.port_of_loading || shipment.portOfLoading || shipment.origin || '',
      portOfDischarge: shipment.port_of_discharge || shipment.portOfDischarge || shipment.destination || '',
      destinationPort: shipment.destination_port || shipment.destinationPort || shipment.port_of_discharge || shipment.portOfDischarge || shipment.destination || '',
      carrier: shipment.carrier,
      vesselName: shipment.vessel_name || shipment.vesselName || '',
      containerType: shipment.container_type || shipment.containerType || '',
      bookingReference: shipment.booking_reference,
      estimatedDeparture: shipment.estimated_departure,
      actualDeparture: shipment.actual_departure,
      estimatedArrival: shipment.estimated_arrival,
      actualArrival: shipment.actual_arrival,
      coffeeType: shipment.coffee_type,
      
      quantity: shipment.contract_quantity || 0,
      containerNumber: shipment.container_number,
      sealNumber: shipment.seal_number,
      transportMode: shipment.transport_mode || 'LAND_SEA',
      currentLocation: shipment.current_location,
      lastUpdated: shipment.updated_at || shipment.created_at,
      createdAt: shipment.created_at
    }));

    logger.info(`[SHIPPING] ✅ Retrieved ${normalizedShipments.length} shipments`);

    res.json({
      success: true,
      data: normalizedShipments,
      count: normalizedShipments.length,
      timestamp: new Date().toISOString()
    });

  } catch (error: any) {
    logger.error('[SHIPPING] Error fetching shipments:', error);
    res.status(500).json({
      success: false,
      error: {
        code: 'INTERNAL_ERROR',
        message: error.message || 'Failed to fetch shipments'
      },
      timestamp: new Date().toISOString()
    });
  }
});

/**
 * GET /api/v1/shipping/shipments/:shipmentId
 * Get specific shipment details
 */
router.get('/shipments/:shipmentId', authMiddleware, async (req: Request, res: Response) => {
  try {
    const { shipmentId } = req.params;
    logger.info(`[SHIPPING] Fetching shipment: ${shipmentId}`);

    const shipment = await dbService.get(`
      SELECT 
        s.*,
        c.exporter_id,
        c.buyer_id,
        c.quantity as contract_quantity,
        c.coffee_type,
        c.coffee_grade,
        c.buyer_country
      FROM shipments s
      LEFT JOIN contracts c ON s.contract_id = c.contract_id
      WHERE s.shipment_id = $1
    `, [shipmentId]);

    if (!shipment) {
      return res.status(404).json({
        success: false,
        error: {
          code: 'NOT_FOUND',
          message: 'Shipment not found'
        },
        timestamp: new Date().toISOString()
      });
    }

    const normalizedShipment = {
      shipmentId: shipment.shipment_id,
      contractId: shipment.contract_id,
      exporterId: shipment.exporter_id,
      buyerId: shipment.buyer_id,
      buyerCountry: shipment.buyer_country,
      status: shipment.status,
      origin: shipment.origin || 'ADDIS_ABABA',
      destination: shipment.destination || 'DJIBOUTI',
      portOfLoading: shipment.port_of_loading || shipment.portOfLoading || shipment.origin || '',
      portOfDischarge: shipment.port_of_discharge || shipment.portOfDischarge || shipment.destination || '',
      destinationPort: shipment.destination_port || shipment.destinationPort || shipment.port_of_discharge || shipment.portOfDischarge || shipment.destination || '',
      carrier: shipment.carrier,
      vesselName: shipment.vessel_name || shipment.vesselName || '',
      containerType: shipment.container_type || shipment.containerType || '',
      bookingReference: shipment.booking_reference,
      estimatedDeparture: shipment.estimated_departure,
      actualDeparture: shipment.actual_departure,
      estimatedArrival: shipment.estimated_arrival,
      actualArrival: shipment.actual_arrival,
      coffeeType: shipment.coffee_type,
      
      quantity: shipment.contract_quantity || 0,
      containerNumber: shipment.container_number,
      sealNumber: shipment.seal_number,
      transportMode: shipment.transport_mode || 'LAND_SEA',
      currentLocation: shipment.current_location,
      lastUpdated: shipment.updated_at || shipment.created_at,
      createdAt: shipment.created_at
    };

    res.json({
      success: true,
      data: normalizedShipment,
      timestamp: new Date().toISOString()
    });

  } catch (error: any) {
    logger.error('[SHIPPING] Error fetching shipment:', error);
    res.status(500).json({
      success: false,
      error: {
        code: 'INTERNAL_ERROR',
        message: error.message
      },
      timestamp: new Date().toISOString()
    });
  }
});

/**
 * GET /api/v1/shipping/bookings
 * Get all shipping bookings
 */
router.get('/bookings', authMiddleware, async (req: Request, res: Response) => {
  try {
    logger.info('[SHIPPING] Fetching shipping bookings...');

    // Bookings live in shipping_bookings; join the real shipment row
    // (and its contract) for the display fields. Existing response fields
    // are unchanged; booking details are included for exporter form prefill.
    // bookingId is the BOOK- id, shipmentId is now the REAL
    // shipment (previously it was the phantom row's id), contractId /
    // exporterId / buyerId come from the real shipment's contract.
    // Previously this selected every shipments row with no filter, so
    // every shipment was mislabelled as a booking (and real bookings
    // came back with a doubled 'BOOK-BOOK-...' bookingId).
    const user = (req as any).user || {};
    const filters: string[] = [];
    const params: string[] = [];
    if (String(user.role || '').toUpperCase() === 'EXPORTER') {
      const exporterId = String(user.exporterId || '').trim();
      if (!exporterId) {
        return res.status(401).json({
          success: false,
          error: { code: 'UNAUTHORIZED', message: 'Exporter ID not found in token' },
          timestamp: new Date().toISOString(),
        });
      }
      params.push(exporterId);
      filters.push(`c.exporter_id = $${params.length}`);
    }
    const shipmentId = String(req.query.shipmentId || '').trim();
    if (shipmentId) {
      params.push(shipmentId);
      filters.push(`b.shipment_id = $${params.length}`);
    }

    const bookings = await dbService.all(`
      SELECT 
        b.booking_id,
        b.shipment_id,
        b.carrier,
        b.vessel_name,
        b.voyage_number,
        b.container_type,
        b.number_of_containers,
        b.special_instructions,
        b.origin,
        b.destination,
        b.estimated_departure,
        b.estimated_arrival,
        b.status,
        b.created_at,
        s.contract_id,
        c.exporter_id,
        c.buyer_id
      FROM shipping_bookings b
      LEFT JOIN shipments s ON s.shipment_id = b.shipment_id
      LEFT JOIN contracts c ON s.contract_id = c.contract_id
      ${filters.length ? `WHERE ${filters.join(' AND ')}` : ''}
      ORDER BY b.created_at DESC
    `, params);

    const normalizedBookings = bookings.map((booking: any) => ({
      bookingId: booking.booking_id,
      shipmentId: booking.shipment_id,
      contractId: booking.contract_id,
      exporterId: booking.exporter_id,
      buyerId: booking.buyer_id,
      carrier: booking.carrier,
      vesselName: booking.vessel_name,
      voyageNumber: booking.voyage_number,
      containerType: booking.container_type,
      numberOfContainers: booking.number_of_containers,
      specialInstructions: booking.special_instructions,
      origin: booking.origin || '',
      destination: booking.destination || '',
      estimatedDeparture: booking.estimated_departure,
      estimatedArrival: booking.estimated_arrival,
      bookingStatus: booking.status === 'CUSTOMS_CLEARED' ? 'CONFIRMED' : 'PENDING',
      // Raw lifecycle status from shipping_bookings (BOOKED/LOADED/IN_TRANSIT/
      // ARRIVED/DELIVERED). bookingStatus above is a two-value display label
      // only; without this field a consumer could not tell a BOOKED booking
      // from a DELIVERED one (matrix §16 #43 follow-up, found live in REM7).
      status: booking.status,
      createdAt: booking.created_at
    }));

    logger.info(`[SHIPPING] ✅ Retrieved ${normalizedBookings.length} bookings`);

    res.json({
      success: true,
      data: normalizedBookings,
      count: normalizedBookings.length,
      timestamp: new Date().toISOString()
    });

  } catch (error: any) {
    logger.error('[SHIPPING] Error fetching bookings:', error);
    res.status(500).json({
      success: false,
      error: {
        code: 'INTERNAL_ERROR',
        message: error.message || 'Failed to fetch bookings'
      },
      timestamp: new Date().toISOString()
    });
  }
});

/**
 * GET /api/v1/shipping/tracking
 * Get shipment tracking information
 */
router.get('/tracking', authMiddleware, async (req: Request, res: Response) => {
  try {
    const { shipmentId, bookingReference } = req.query;
    logger.info('[SHIPPING] Fetching tracking information...');

    let query = `
      SELECT 
        s.*,
        c.exporter_id,
        c.buyer_id
      FROM shipments s
      LEFT JOIN contracts c ON s.contract_id = c.contract_id
      WHERE 1=1
    `;

    const params: any[] = [];

    if (shipmentId) {
      query += ` AND s.shipment_id = $${params.length + 1}`;
      params.push(shipmentId);
    }

    if (bookingReference) {
      query += ` AND s.booking_reference = $${params.length + 1}`;
      params.push(bookingReference);
    }

    query += ` ORDER BY s.created_at DESC`;

    const trackingData = await dbService.all(query, params);

    const normalizedTracking = trackingData.map((track: any) => ({
      trackingId: `TRACK-${track.shipment_id}`,
      shipmentId: track.shipment_id,
      bookingReference: track.booking_reference,
      contractId: track.contract_id,
      status: track.status,
      currentLocation: track.current_location || track.origin || 'ADDIS_ABABA',
      origin: track.origin || 'ADDIS_ABABA',
      destination: track.destination || 'DJIBOUTI',
      estimatedArrival: track.estimated_arrival,
      actualArrival: track.actual_arrival,
      carrier: track.carrier,
      lastUpdated: track.updated_at || track.created_at,
      trackingEvents: [
        {
          event: 'BOOKING_CONFIRMED',
          location: track.origin || 'ADDIS_ABABA',
          timestamp: track.created_at,
          description: 'Shipment booking confirmed'
        },
        track.status === 'LAND_TRANSPORT' || track.status === 'ARRIVED_PORT' || track.status === 'PORT_WAREHOUSED' || track.status === 'VESSEL_LOADED' || track.status === 'IN_TRANSIT' || track.status === 'DESTINATION_PORT' || track.status === 'DELIVERED' ? {
          event: 'IN_TRANSIT',
          location: track.current_location || 'EN_ROUTE',
          timestamp: track.updated_at || track.created_at,
          description: 'Shipment in transit'
        } : null,
        track.status === 'DELIVERED' ? {
          event: 'DELIVERED',
          location: track.destination || 'DJIBOUTI',
          timestamp: track.actual_arrival || track.updated_at,
          description: 'Shipment delivered'
        } : null
      ].filter(e => e !== null)
    }));

    logger.info(`[SHIPPING] ✅ Retrieved ${normalizedTracking.length} tracking records`);

    res.json({
      success: true,
      data: normalizedTracking,
      count: normalizedTracking.length,
      timestamp: new Date().toISOString()
    });

  } catch (error: any) {
    logger.error('[SHIPPING] Error fetching tracking:', error);
    res.status(500).json({
      success: false,
      error: {
        code: 'INTERNAL_ERROR',
        message: error.message || 'Failed to fetch tracking information'
      },
      timestamp: new Date().toISOString()
    });
  }
});

/**
 * POST /api/v1/shipping/bookings
 * Create a new shipping booking
 */
router.post('/bookings', authMiddleware,
  requireRole('EXPORTER', 'SHIPPING', 'SHIPPING_ADMIN', 'ECTA', 'ECTA_ADMIN'),
  [
    // shipmentID is REQUIRED: shipping_bookings.shipment_id is NOT NULL,
    // so a missing/empty value used to leak the Postgres not-null
    // constraint as a 500 INTERNAL_ERROR. Fail fast with 400 instead.
    body('shipmentID').isString().withMessage('shipmentID must be a string').trim().notEmpty().withMessage('shipmentID is required'),
    body('shippingLine').isString().withMessage('Shipping line must be a string').trim().notEmpty().withMessage('Shipping line is required'),
    body('portOfLoading').isString().withMessage('Port of loading must be a string').trim().notEmpty().withMessage('Port of loading is required'),
    body('portOfDischarge').isString().withMessage('Port of discharge must be a string').trim().notEmpty().withMessage('Port of discharge is required'),
    // bookingID is OPTIONAL (generated as BOOK-<Date.now()> when absent),
    // but a provided value must not be empty.
    body('bookingID').optional().isString().withMessage('bookingID must be a string').trim().notEmpty().withMessage('bookingID must not be empty'),
    // Container count and estimated arrival are optional carrier details;
    // validate them when supplied so malformed values cannot reach Postgres.
    body('numberOfContainers').optional().isInt({ min: 1 }).withMessage('Number of containers must be a whole number of at least 1'),
    body('containerType').isIn(['DRY', 'REEFER', 'OPEN_TOP']).withMessage('Container type must be DRY, REEFER or OPEN_TOP'),
    body('estimatedDepartureDate').notEmpty().isISO8601().withMessage('A valid estimated departure date is required'),
    body('estimatedArrivalDate').optional().isISO8601().withMessage('Estimated arrival date must be a valid date'),
  ],
  validateRequest,
  async (req: Request, res: Response) => {
  try {
    const {
      bookingID: providedBookingID, // Accept bookingID from request
      shipmentID,
      exporterID,
      shippingLine,
      vesselName,
      voyageNumber,
      containerType,
      numberOfContainers,
      portOfLoading,
      portOfDischarge,
      estimatedDepartureDate,
      estimatedArrivalDate
    } = req.body;
    // The booking dialog's Special Instructions field used to be dropped
    // here (no column existed); migration 081 adds it and it is stored.
    const { specialInstructions } = req.body as any;

    // Use provided bookingID or generate one
    const bookingID = providedBookingID || `BOOK-${Date.now()}`;
    
    logger.info(`[SHIPPING] Creating booking: ${bookingID} for shipment: ${shipmentID}`);

    const existingBooking = await dbService.get(
      `SELECT booking_id, status FROM shipping_bookings
        WHERE shipment_id = $1 AND status <> 'CANCELLED'
        ORDER BY created_at DESC LIMIT 1`,
      [shipmentID]
    );
    if (existingBooking) {
      return res.status(409).json({
        success: false,
        error: {
          code: 'FREIGHT_BOOKING_ALREADY_EXISTS',
          message: `Shipment ${shipmentID} already has booking ${existingBooking.booking_id} (${existingBooking.status}). Review that booking instead of creating a duplicate.`,
          existingBooking: { bookingID: existingBooking.booking_id, status: existingBooking.status },
        },
        timestamp: new Date().toISOString(),
      });
    }

    // Insert the booking into shipping_bookings (not shipments — the
    // old phantom-row shape). The request fields the old INSERT silently
    // dropped (exporterID, vesselName, voyageNumber, containerType,
    // numberOfContainers) are now persisted. Response shape unchanged.
    await dbService.run(`
      INSERT INTO shipping_bookings (
        booking_id, shipment_id, exporter_id, carrier, vessel_name,
        voyage_number, container_type, number_of_containers, origin,
        destination, estimated_departure, estimated_arrival, status,
        special_instructions, created_at, updated_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, NOW(), NOW())
    `, [
      bookingID,
      // shipmentID is validated non-empty above (400 VALIDATION_ERROR),
      // so this can never be null — never leak the NOT NULL constraint.
      shipmentID,
      exporterID || null,
      shippingLine,
      vesselName || null,
      voyageNumber || null,
      containerType,
      numberOfContainers || null,
      portOfLoading,
      portOfDischarge,
      estimatedDepartureDate || null,
      estimatedArrivalDate || null,
      'BOOKED',
      specialInstructions || null
    ]);

    logger.info(`[SHIPPING] ✅ Booking created: ${bookingID}`);

    // The booking is stored in shipping_bookings (status BOOKED), but
    // the shipping portal's freightBookings list reads shipments WHERE
    // status = 'FREIGHT_BOOKED' — and nothing ever moved the real shipment
    // there, so bookings were invisible in the portal. Mirror the booked
    // shipment to FREIGHT_BOOKED ONLY when the shipment's lifecycle and
    // transport mode support it (M2/M3):
    //  - FROM-STATE: only a ledger-confirmed CUSTOMS_CLEARED shipment
    //    advances to FREIGHT_BOOKED. The chaincode enforces the same
    //    edge. A carrier booking recorded after delivery remains a
    //    booking record and does not rewrite the terminal shipment state.
    //  - TRANSPORT MODE: a freight booking is a sea-freight booking
    //    (vessel/voyage/container). An AIR shipment never takes
    //    FREIGHT_BOOKED — its air paperwork is the airway bill (LOADED).
    //    The ledger's TransportMode (SEA/AIR) is authoritative: the
    //    Postgres transport_mode column is the migration-029 default
    //    'LAND_SEA' (the create-shipment insert never writes it), so it
    //    cannot tell SEA from AIR.
    // The ledger is the source of truth for the lifecycle transition.
    // When it cannot be read or the shipment is at another state, the
    // booking record is retained as BOOKED and the response includes a
    // warning; no shipment status is written to either store.
    let blockchainSynced = false;
    let blockchainWarning: string | null = null;
    // The chain write that moves the shipment to FREIGHT_BOOKED. Its
    // txId is the booking's chain proof (there is no standalone
    // BOOKING_* ledger doc — the chain state lives on the shipment
    // doc), so capture it for the response instead of dropping it.
    let bookingChainTxId: string | null = null;
    let shipmentStatus: string | null = null;
    if (shipmentID) {
      // Ledger state first: status + transport mode (authoritative).
      let ledgerStatus: string | null = null;
      let ledgerMode: string | null = null;
      try {
        const ledgerShipment = await fabricService.getShipment(shipmentID);
        if (ledgerShipment?.success && ledgerShipment?.data) {
          ledgerStatus = String(ledgerShipment.data.status || ledgerShipment.data.Status || '');
          ledgerMode = String(ledgerShipment.data.transportMode || ledgerShipment.data.TransportMode || '');
        } else {
          logger.warn(`[SHIPPING] Could not read shipment ${shipmentID} from the ledger: ${ledgerShipment?.error || 'not found'}; Postgres status will gate the PG mirror only`);
        }
      } catch (ledgerError: any) {
        logger.warn(`[SHIPPING] Ledger read failed for shipment ${shipmentID}: ${ledgerError.message}; Postgres status will gate the PG mirror only`);
      }

      // Postgres status (fallback signal for the PG mirror only).
      let pgStatus: string | null = null;
      try {
        const pgRow: any = await dbService.get(
          'SELECT status FROM shipments WHERE shipment_id = $1',
          [shipmentID]
        );
        pgStatus = pgRow?.status ? String(pgRow.status) : null;
      } catch (pgError: any) {
        logger.warn(`[SHIPPING] Postgres shipment lookup failed for ${shipmentID}: ${pgError.message}`);
      }

      const gateStatus = String(ledgerStatus || pgStatus || '').trim().toUpperCase();
      shipmentStatus = ledgerStatus || pgStatus;
      const isAir = ledgerMode ? ledgerMode.trim().toUpperCase() === 'AIR' : false;
      if (!ledgerStatus) {
        blockchainWarning = `Ledger status for shipment ${shipmentID} could not be verified, so no chain or shipment-mirror update was attempted`;
        logger.warn(`[SHIPPING] ${blockchainWarning}`);
      } else if (isAir) {
        blockchainWarning = `Shipment ${shipmentID} uses air transport; a sea freight booking cannot advance its shipment status`;
        logger.warn(`[SHIPPING] ${blockchainWarning}`);
      } else if (gateStatus !== 'CUSTOMS_CLEARED') {
        blockchainWarning = `Shipment ${shipmentID} is ${gateStatus || 'unknown'}; freight can only be booked after customs clearance`;
        logger.warn(`[SHIPPING] ${blockchainWarning}`);
      } else {
        try {
          await fabricService.connectAsOrg('ShippingMSP');
          const chainResult = await fabricService.updateShipmentStatus(shipmentID, 'FREIGHT_BOOKED');
          blockchainSynced = !!chainResult?.success;
          if (!blockchainSynced) {
            blockchainWarning = `Chaincode status update did not succeed: ${chainResult?.error || 'unknown error'}`;
            logger.warn(`[SHIPPING] ${blockchainWarning}`);
          } else {
            bookingChainTxId = chainResult?.txId || null;
            const mirrored = await dbService.run(
              `UPDATE shipments
               SET status = 'FREIGHT_BOOKED', updated_at = NOW()
               WHERE shipment_id = $1 AND status IN ('CREATED', 'CUSTOMS_CLEARED')`,
              [shipmentID]
            );
            if ((mirrored as any)?.rowCount === 0) {
              const currentMirror = await dbService.get('SELECT status FROM shipments WHERE shipment_id = $1', [shipmentID]);
              if (String(currentMirror?.status || '').toUpperCase() !== 'FREIGHT_BOOKED') {
                blockchainWarning = `Shipment ${shipmentID} advanced on Fabric, but its PostgreSQL mirror is already at ${currentMirror?.status || 'an unknown state'} and was left unchanged`;
                logger.warn(`[SHIPPING] ${blockchainWarning}`);
              }
            }
            try {
              const { CacheInvalidation } = await import('../services/blockchainCacheService');
              CacheInvalidation.shipment(shipmentID);
            } catch { /* best-effort */ }
          }
        } catch (chainError: any) {
          blockchainWarning = `Fabric freight booking failed; the shipment status was not changed in PostgreSQL: ${chainError.message}`;
          logger.warn(`[SHIPPING] ${blockchainWarning}`);
        }
      }
    } else {
      blockchainWarning = 'No shipmentID was supplied, so no shipment status was updated';
    }
    // Audit: this inline chain move never wrote an audit_trail row.
    // Best-effort — a failed audit write must not fail the move.
    await logAuditBestEffort(req, {
      entityType: 'BOOKING',
      entityId: bookingID,
      action: 'CREATE',
      newValue: 'BOOKED',
      reason: `Booking created for shipment ${shipmentID}`,
      blockchainTxId: bookingChainTxId || undefined,
      metadata: { shipmentID, blockchainSynced, blockchainWarning, blockchainTxId: bookingChainTxId || null },
    }, `booking ${bookingID} create`);


    // In-app notification (persisted feed + live WS broadcast). A
    // post-delivery booking is a logistics record only; do not claim the
    // terminal shipment moved back to FREIGHT_BOOKED.
    if (shipmentID) {
      await notificationService.emitWorkflowEvent({
        type: blockchainSynced ? 'shipment_status_updated' : 'freight_booking_recorded',
        title: blockchainSynced ? `Freight booked for shipment ${shipmentID}` : `Freight booking recorded for shipment ${shipmentID}`,
        message: blockchainSynced
          ? `Freight booking ${bookingID} advanced shipment ${shipmentID} to FREIGHT_BOOKED.`
          : `Freight booking ${bookingID} was saved. Shipment ${shipmentID} remains ${shipmentStatus || 'at its current ledger state'}; no lifecycle transition was recorded.`,
        entityType: 'shipment', entityId: shipmentID, severity: blockchainSynced ? 'info' : 'warning',
        roles: ['SHIPPING', 'ECTA'],
        actionUrl: '/portals/exporter?tab=shipments',
        actionUrls: { SHIPPING: '/portals/shipping?tab=shipments' },
      });
    }

    res.json({
      success: true,
      data: {
        bookingID,
        shipmentID,
        status: 'BOOKED',
        shippingLine,
        vesselName,
        voyageNumber,
        portOfLoading,
        portOfDischarge,
        blockchainSynced,
        shipmentStatus,
        // txId in both places, matching the release-endpoint pattern:
        // top-level for the caller, under data for readers that only
        // look there. Previously neither carried it.
        txId: bookingChainTxId,
        ...(blockchainWarning ? { blockchainWarning } : {})
      },
      txId: bookingChainTxId,
      timestamp: new Date().toISOString()
    });

  } catch (error: any) {
    logger.error('[SHIPPING] Error creating booking:', error);
    res.status(500).json({
      success: false,
      error: {
        code: 'INTERNAL_ERROR',
        message: error.message || 'Failed to create booking'
      },
      timestamp: new Date().toISOString()
    });
  }
});

/**
 * POST /api/v1/shipping/bookings/:bookingId/load
 * Record cargo loading
 */
router.post('/bookings/:bookingId/load', authMiddleware,
  requireRole('SHIPPING', 'SHIPPING_ADMIN'), (_req: Request, res: Response) =>
    res.status(410).json({
      success: false,
      error: {
        code: 'DEDICATED_SHIPMENT_ACTION_REQUIRED',
        message: 'Legacy booking status actions are disabled. Advance the linked shipment through its dedicated land-transport, port, vessel, transit, and delivery actions.',
      },
      timestamp: new Date().toISOString(),
    })
  );

router.post('/bookings/:bookingId/depart', authMiddleware,
  requireRole('SHIPPING', 'SHIPPING_ADMIN'), (_req: Request, res: Response) =>
    res.status(410).json({
      success: false,
      error: { code: 'DEDICATED_SHIPMENT_ACTION_REQUIRED', message: 'Record vessel departure through the linked shipment workflow so Fabric, the database mirror, and audit history advance together.' },
      timestamp: new Date().toISOString(),
    })
  );

router.post('/bookings/:bookingId/arrive', authMiddleware,
  requireRole('SHIPPING', 'SHIPPING_ADMIN'), (_req: Request, res: Response) =>
    res.status(410).json({
      success: false,
      error: { code: 'DEDICATED_SHIPMENT_ACTION_REQUIRED', message: 'Record destination arrival through the linked shipment workflow so Fabric, the database mirror, and audit history advance together.' },
      timestamp: new Date().toISOString(),
    })
  );

router.post('/bookings/:bookingId/deliver', authMiddleware,
  requireRole('SHIPPING', 'SHIPPING_ADMIN'), (_req: Request, res: Response) =>
    res.status(410).json({
      success: false,
      error: { code: 'DEDICATED_SHIPMENT_ACTION_REQUIRED', message: 'Complete delivery through the linked shipment workflow so post-delivery actions are initialized.' },
      timestamp: new Date().toISOString(),
    })
  );

/**
 * PUT /api/v1/shipping/bookings/:bookingId/amend
 * Amend shipping booking details
 */
router.put('/bookings/:bookingId/amend',
  authMiddleware,
  requireRole('SHIPPING', 'SHIPPING_ADMIN', 'EXPORTER'),
  [
    param('bookingId').notEmpty().withMessage('Booking ID is required'),
    body('amendmentReason').notEmpty().withMessage('Amendment reason is required'),
    // Same unchecked-write holes as the create route: a non-numeric
    // container count or a garbage date used to surface as a Postgres
    // 500. There is no booking-amend form in the portals — API backstop.
    body('newNumberOfContainers').optional().isInt({ min: 1 }).withMessage('New number of containers must be a whole number of at least 1'),
    body('newContainerType').optional().isIn(['DRY', 'REEFER', 'OPEN_TOP']).withMessage('Container type must be DRY, REEFER or OPEN_TOP'),
    body('newEstimatedDeparture').optional().isISO8601().withMessage('New estimated departure must be a valid date'),
    body('newEstimatedArrival').optional().isISO8601().withMessage('New estimated arrival must be a valid date'),
  ],
  validateRequest,
  async (req: Request, res: Response) => {
    try {
      const { bookingId } = req.params;
      const {
        amendmentReason,
        newVesselName,
        newVoyageNumber,
        newEstimatedDeparture,
        newEstimatedArrival,
        newContainerType,
        newNumberOfContainers,
        additionalNotes
      } = req.body;
      const user = (req as any).user;

      logger.info(`[SHIPPING] Amending booking: ${bookingId}`);

      // Get current booking
      const currentBooking = await dbService.get(
        'SELECT * FROM shipping_bookings WHERE booking_id = $1',
        [bookingId]
      );

      if (!currentBooking) {
        return res.status(404).json({
          success: false,
          error: { code: 'BOOKING_NOT_FOUND', message: 'Booking not found' },
          timestamp: new Date().toISOString()
        });
      }

      const amendmentId = `AMD-${bookingId}-${Date.now()}`;

      // Record amendment
      await dbService.run(`
        INSERT INTO booking_amendments (
          amendment_id, booking_id, amendment_reason, amended_by,
          old_vessel_name, new_vessel_name, old_voyage_number, new_voyage_number,
          old_departure, new_departure, old_arrival, new_arrival,
          old_container_type, new_container_type, old_container_count, new_container_count,
          additional_notes, status, created_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, CURRENT_TIMESTAMP)
      `, [
        amendmentId,
        bookingId,
        amendmentReason,
        user.username,
        currentBooking.vessel_name,
        newVesselName || currentBooking.vessel_name,
        currentBooking.voyage_number,
        newVoyageNumber || currentBooking.voyage_number,
        currentBooking.estimated_departure,
        newEstimatedDeparture || currentBooking.estimated_departure,
        currentBooking.estimated_arrival,
        newEstimatedArrival || currentBooking.estimated_arrival,
        currentBooking.container_type,
        newContainerType || currentBooking.container_type,
        currentBooking.number_of_containers,
        newNumberOfContainers || currentBooking.number_of_containers,
        additionalNotes || '',
        'APPROVED'
      ]);

      // Update booking with amendments
      const updates: string[] = [];
      const values: any[] = [];
      let paramIndex = 1;

      if (newVesselName) {
        updates.push(`vessel_name = $${paramIndex++}`);
        values.push(newVesselName);
      }
      if (newVoyageNumber) {
        updates.push(`voyage_number = $${paramIndex++}`);
        values.push(newVoyageNumber);
      }
      if (newEstimatedDeparture) {
        updates.push(`estimated_departure = $${paramIndex++}`);
        values.push(newEstimatedDeparture);
      }
      if (newEstimatedArrival) {
        updates.push(`estimated_arrival = $${paramIndex++}`);
        values.push(newEstimatedArrival);
      }
      if (newContainerType) {
        updates.push(`container_type = $${paramIndex++}`);
        values.push(newContainerType);
      }
      if (newNumberOfContainers) {
        updates.push(`number_of_containers = $${paramIndex++}`);
        values.push(newNumberOfContainers);
      }

      if (updates.length > 0) {
        updates.push(`updated_at = NOW()`);
        values.push(bookingId);
        
        await dbService.run(
          `UPDATE shipping_bookings SET ${updates.join(', ')} WHERE booking_id = $${paramIndex}`,
          values
        );
      }

      logger.info(`✅ [SHIPPING] Booking amended: ${bookingId} - ${amendmentId}`);

      res.json({
        success: true,
        data: {
          amendmentId,
          bookingId,
          amendmentReason,
          status: 'APPROVED',
          amendedFields: {
            vesselName: newVesselName,
            voyageNumber: newVoyageNumber,
            estimatedDeparture: newEstimatedDeparture,
            estimatedArrival: newEstimatedArrival,
            containerType: newContainerType,
            numberOfContainers: newNumberOfContainers
          }
        },
        message: 'Booking amended successfully',
        timestamp: new Date().toISOString()
      });

    } catch (error: any) {
      logger.error('[SHIPPING] Error amending booking:', error);
      res.status(500).json({
        success: false,
        error: { code: 'AMENDMENT_FAILED', message: 'Failed to amend booking' },
        timestamp: new Date().toISOString()
      });
    }
  }
);

/**
 * DELETE /api/v1/shipping/bookings/:bookingId/cancel
 * Cancel shipping booking
 */
router.delete('/bookings/:bookingId/cancel',
  authMiddleware,
  requireRole('SHIPPING', 'SHIPPING_ADMIN', 'EXPORTER'),
  [
    param('bookingId').notEmpty().withMessage('Booking ID is required'),
    body('cancellationReason').notEmpty().withMessage('Cancellation reason is required'),
  ],
  validateRequest,
  async (req: Request, res: Response) => {
    try {
      const { bookingId } = req.params;
      const { cancellationReason, cancelledBy } = req.body;
      const user = (req as any).user;

      logger.info(`[SHIPPING] Cancelling booking: ${bookingId}`);

      // Check if booking can be cancelled (not yet loaded/departed)
      const booking = await dbService.get(
        'SELECT * FROM shipping_bookings WHERE booking_id = $1',
        [bookingId]
      );

      if (!booking) {
        return res.status(404).json({
          success: false,
          error: { code: 'BOOKING_NOT_FOUND', message: 'Booking not found' },
          timestamp: new Date().toISOString()
        });
      }

      if (['LOADED', 'DEPARTED', 'ARRIVED', 'DELIVERED', 'CANCELLED'].includes(booking.status)) {
        return res.status(400).json({
          success: false,
          error: { 
            code: 'CANCELLATION_NOT_ALLOWED', 
            message: `Cannot cancel booking with status: ${booking.status}` 
          },
          timestamp: new Date().toISOString()
        });
      }

      // Update booking status to CANCELLED
      await dbService.run(`
        UPDATE shipping_bookings
        SET status = 'CANCELLED',
            cancellation_reason = $1,
            cancelled_by = $2,
            cancellation_date = NOW(),
            updated_at = NOW()
        WHERE booking_id = $3
      `, [
        cancellationReason,
        cancelledBy || user.username,
        bookingId
      ]);

      // Audit: the booking cancel is PG-only (no chain call) and never
      // wrote an audit_trail row — the CREATE rows exist, the cancel
      // of a BOOKED booking wrote none (fix/audit-gaps-4, gap 1).
      // Best-effort — a failed audit write must not fail the cancel.
      // No operation txId exists, so none is passed: the column falls
      // back to the audit log's own CreateAuditLog txId, as on the
      // CREATE rows when the chain mirror was unavailable. Never an
      // invented txId.
      await logAuditBestEffort(req, {
        entityType: 'BOOKING',
        entityId: bookingId,
        action: 'CANCEL',
        oldValue: booking.status,
        newValue: 'CANCELLED',
        reason: cancellationReason,
        metadata: { shipmentId: booking.shipment_id, cancellationReason, cancelledBy: cancelledBy || user.username, blockchainTxId: null },
      }, `booking ${bookingId} cancel`);

      logger.info(`✅ [SHIPPING] Booking cancelled: ${bookingId}`);

      res.json({
        success: true,
        data: {
          bookingId,
          status: 'CANCELLED',
          cancellationReason,
          cancelledBy: cancelledBy || user.username,
          cancellationDate: new Date().toISOString()
        },
        message: 'Booking cancelled successfully',
        timestamp: new Date().toISOString()
      });

    } catch (error: any) {
      logger.error('[SHIPPING] Error cancelling booking:', error);
      res.status(500).json({
        success: false,
        error: { code: 'CANCELLATION_FAILED', message: 'Failed to cancel booking' },
        timestamp: new Date().toISOString()
      });
    }
  }
);

/**
 * POST /api/v1/shipping/bookings/:bookingId/containers/allocate
 * Allocate specific containers to booking
 */
router.post('/bookings/:bookingId/containers/allocate',
  authMiddleware,
  requireRole('SHIPPING', 'SHIPPING_ADMIN'),
  [
    param('bookingId').notEmpty().withMessage('Booking ID is required'),
    body('containers').isArray({ min: 1 }).withMessage('At least one container is required'),
  ],
  validateRequest,
  async (req: Request, res: Response) => {
    try {
      const { bookingId } = req.params;
      const { containers, allocatedBy } = req.body;
      const user = (req as any).user;

      logger.info(`[SHIPPING] Allocating ${containers.length} containers to booking: ${bookingId}`);

      // Validate container format
      for (const container of containers) {
        if (!container.containerNumber || !container.containerType || !container.sizeType) {
          return res.status(400).json({
            success: false,
            error: { 
              code: 'INVALID_CONTAINER', 
              message: 'Each container must have containerNumber, containerType, and sizeType' 
            },
            timestamp: new Date().toISOString()
          });
        }
      }

      // Store container allocations
      for (const container of containers) {
        await dbService.run(`
          INSERT INTO container_allocations (
            container_id, booking_id, container_number, container_type,
            size_type, condition, allocated_by, allocated_date, status, created_at
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, CURRENT_TIMESTAMP)
        `, [
          `CONT-${bookingId}-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`,
          bookingId,
          container.containerNumber,
          container.containerType,
          container.sizeType,
          container.condition || 'GOOD',
          allocatedBy || user.username,
          new Date().toISOString(),
          'ALLOCATED'
        ]);
      }

      // Update booking with container info
      const containerNumbers = containers.map((c: any) => c.containerNumber).join(',');
      await dbService.run(`
        UPDATE shipping_bookings
        SET container_number = $1,
            number_of_containers = $2,
            updated_at = NOW()
        WHERE booking_id = $3
      `, [
        containerNumbers,
        containers.length,
        bookingId
      ]);

      logger.info(`✅ [SHIPPING] Containers allocated to booking: ${bookingId}`);

      res.json({
        success: true,
        data: {
          bookingId,
          containersAllocated: containers.length,
          containers: containers.map((c: any) => ({
            containerNumber: c.containerNumber,
            containerType: c.containerType,
            sizeType: c.sizeType,
            status: 'ALLOCATED'
          })),
          allocationDate: new Date().toISOString()
        },
        message: 'Containers allocated successfully',
        timestamp: new Date().toISOString()
      });

    } catch (error: any) {
      logger.error('[SHIPPING] Error allocating containers:', error);
      res.status(500).json({
        success: false,
        error: { code: 'ALLOCATION_FAILED', message: 'Failed to allocate containers' },
        timestamp: new Date().toISOString()
      });
    }
  }
);

/**
 * POST /api/v1/shipping/containers/:containerId/stuffing-report
 * Record container stuffing report
 */
router.post('/containers/:containerId/stuffing-report',
  authMiddleware,
  requireRole('SHIPPING', 'SHIPPING_ADMIN'),
  [
    param('containerId').notEmpty().withMessage('Container ID is required'),
    body('containerNumber').notEmpty().withMessage('Container number is required'),
    body('stuffingDate').notEmpty().withMessage('Stuffing date is required'),
  ],
  validateRequest,
  async (req: Request, res: Response) => {
    try {
      const { containerId } = req.params;
      const {
        containerNumber,
        stuffingDate,
        stuffingLocation,
        cargoDescription,
        packageCount,
        grossWeight,
        netWeight,
        volumeCBM,
        sealNumber,
        stuffingSupervisor,
        photoUrls,
        remarks
      } = req.body;
      const user = (req as any).user;

      logger.info(`[SHIPPING] Recording stuffing report for container: ${containerNumber}`);

      const reportId = `STUFF-${containerId}-${Date.now()}`;

      await dbService.run(`
        INSERT INTO container_stuffing_reports (
          report_id, container_id, container_number, stuffing_date,
          stuffing_location, cargo_description, package_count, gross_weight,
          net_weight, volume_cbm, seal_number, stuffing_supervisor,
          photo_urls, remarks, reported_by, created_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, CURRENT_TIMESTAMP)
      `, [
        reportId,
        containerId,
        containerNumber,
        stuffingDate,
        stuffingLocation || '',
        cargoDescription || '',
        packageCount || 0,
        grossWeight || 0,
        netWeight || 0,
        volumeCBM || 0,
        sealNumber || '',
        stuffingSupervisor || user.username,
        photoUrls ? JSON.stringify(photoUrls) : '[]',
        remarks || '',
        user.username
      ]);

      logger.info(`✅ [SHIPPING] Container stuffing report recorded: ${reportId}`);

      res.status(201).json({
        success: true,
        data: {
          reportId,
          containerId,
          containerNumber,
          stuffingDate,
          packageCount,
          grossWeight,
          sealNumber,
          status: 'STUFFED'
        },
        message: 'Container stuffing report recorded successfully',
        timestamp: new Date().toISOString()
      });

    } catch (error: any) {
      logger.error('[SHIPPING] Error recording stuffing report:', error);
      res.status(500).json({
        success: false,
        error: { code: 'STUFFING_REPORT_FAILED', message: 'Failed to record stuffing report' },
        timestamp: new Date().toISOString()
      });
    }
  }
);

/**
 * GET /api/v1/shipping/bills-of-lading
 * Get all Bills of Lading with filtering
 */
router.get('/bills-of-lading',
  authMiddleware,
  async (req: Request, res: Response) => {
    try {
      const { blType, status, bookingId } = req.query;

      logger.info('[SHIPPING] Fetching Bills of Lading...');

      let query = 'SELECT * FROM bills_of_lading WHERE 1=1';
      const params: any[] = [];
      let paramIndex = 1;

      if (blType) {
        query += ` AND bl_type = $${paramIndex++}`;
        params.push(blType);
      }
      if (status) {
        query += ` AND status = $${paramIndex++}`;
        params.push(status);
      }
      if (bookingId) {
        query += ` AND booking_id = $${paramIndex++}`;
        params.push(bookingId);
      }

      query += ' ORDER BY issue_date DESC';

      const billsOfLading = await dbService.all(query, params);

      res.json({
        success: true,
        data: billsOfLading.map((bl: any) => ({
          blId: bl.bl_id,
          blNumber: bl.bl_number,
          blType: bl.bl_type,
          bookingId: bl.booking_id,
          shipper: bl.shipper,
          consignee: bl.consignee,
          portOfLoading: bl.port_of_loading,
          portOfDischarge: bl.port_of_discharge,
          vesselName: bl.vessel_name,
          voyageNumber: bl.voyage_number,
          containerNumbers: bl.container_numbers,
          status: bl.status,
          issueDate: bl.issue_date,
          onBoardDate: bl.on_board_date
        })),
        count: billsOfLading.length,
        timestamp: new Date().toISOString()
      });

    } catch (error: any) {
      logger.error('[SHIPPING] Error fetching Bills of Lading:', error);
      res.status(500).json({
        success: false,
        error: { code: 'FETCH_FAILED', message: 'Failed to fetch Bills of Lading' },
        timestamp: new Date().toISOString()
      });
    }
  }
);

export default router;
