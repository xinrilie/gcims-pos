import { z } from 'zod';
import { db } from '../lib/db.js';
import { badRequest } from '../lib/errors.js';
import { stockLedgerCsv } from '../lib/csv.js';
import { DateOnly } from './admin-shared.js';

const InventoryQuery = z.object({ q: z.string().trim().max(120).optional() });

const LedgerFilters = z.object({
  q: z.string().trim().max(120).optional(),
  from: DateOnly.optional(), to: DateOnly.optional(),
  stock_location_id: z.string().uuid().optional(),
  movement_type: z.enum(['opening_balance','goods_receipt','sale_consumption','waste','adjustment_in','adjustment_out','transfer_in','transfer_out','return_to_stock','stocktake_in','stocktake_out']).optional()
});

const LedgerQuery = LedgerFilters.extend({
  limit: z.coerce.number().int().min(1).max(200).default(100),
  offset: z.coerce.number().int().min(0).max(50000).default(0)
});

export async function registerAdminInventory(app) {
  app.get('/admin/inventory', { preHandler: [app.authenticate, app.requirePermission('admin.inventory.read')] }, async (request) => {
    const parsed = InventoryQuery.safeParse(request.query);
    if (!parsed.success) throw badRequest('Parameter inventori tidak valid.', parsed.error.issues);
    const { companyId, outletId } = request.gcims;
    const result = await db.query(
      `SELECT ii.id,ii.sku,ii.name,ii.description,ii.is_active,ii.track_lot,ii.track_expiry,
              ii.allow_negative_stock,ii.minimum_stock_base::text,ii.safety_stock_base::text,
              u.code AS base_uom_code,ic.name AS category_name,
              COALESCE((SELECT SUM(t.qty) FROM (SELECT COALESCE(SUM(soh.on_hand_qty_base),0) AS qty FROM gcims.stock_locations sl LEFT JOIN gcims.v_stock_on_hand soh ON soh.company_id=sl.company_id AND soh.outlet_id=sl.outlet_id AND soh.stock_location_id=sl.id AND soh.inventory_item_id=ii.id WHERE sl.company_id=ii.company_id AND sl.outlet_id=$2 AND sl.is_active GROUP BY sl.id) t),0)::text AS on_hand_qty_base,
              (SELECT COUNT(*) FROM gcims.stock_locations sl WHERE sl.company_id=ii.company_id AND sl.outlet_id=$2 AND sl.is_active)::integer AS active_location_count,
              (SELECT MIN(il.expiry_date) FILTER (WHERE COALESCE(lot_balance.on_hand_qty_base,0)>0) FROM gcims.inventory_lots il JOIN gcims.stock_locations expiry_location ON expiry_location.company_id=il.company_id AND expiry_location.outlet_id=$2 AND expiry_location.id=il.stock_location_id AND expiry_location.is_active LEFT JOIN gcims.v_stock_on_hand lot_balance ON lot_balance.company_id=il.company_id AND lot_balance.outlet_id=expiry_location.outlet_id AND lot_balance.stock_location_id=il.stock_location_id AND lot_balance.inventory_item_id=il.inventory_item_id AND lot_balance.lot_id=il.id WHERE ii.track_expiry AND il.company_id=ii.company_id AND il.inventory_item_id=ii.id)::text AS earliest_stock_expiry_date,
              (SELECT MIN(il.expiry_date) FILTER (WHERE COALESCE(lot_balance.on_hand_qty_base,0)>0 AND il.expiry_date >= (now() AT TIME ZONE o.timezone_name)::date) FROM gcims.inventory_lots il JOIN gcims.stock_locations expiry_location ON expiry_location.company_id=il.company_id AND expiry_location.outlet_id=$2 AND expiry_location.id=il.stock_location_id AND expiry_location.is_active LEFT JOIN gcims.v_stock_on_hand lot_balance ON lot_balance.company_id=il.company_id AND lot_balance.outlet_id=expiry_location.outlet_id AND lot_balance.stock_location_id=il.stock_location_id AND lot_balance.inventory_item_id=il.inventory_item_id AND lot_balance.lot_id=il.id WHERE ii.track_expiry AND il.company_id=ii.company_id AND il.inventory_item_id=ii.id)::text AS next_expiry_date,
              COALESCE((SELECT SUM(max(COALESCE(lot_balance.on_hand_qty_base,0),0)) FILTER (WHERE il.expiry_date < (now() AT TIME ZONE o.timezone_name)::date) FROM gcims.inventory_lots il JOIN gcims.stock_locations expiry_location ON expiry_location.company_id=il.company_id AND expiry_location.outlet_id=$2 AND expiry_location.id=il.stock_location_id AND expiry_location.is_active LEFT JOIN gcims.v_stock_on_hand lot_balance ON lot_balance.company_id=il.company_id AND lot_balance.outlet_id=expiry_location.outlet_id AND lot_balance.stock_location_id=il.stock_location_id AND lot_balance.inventory_item_id=il.inventory_item_id AND lot_balance.lot_id=il.id WHERE ii.track_expiry AND il.company_id=ii.company_id AND il.inventory_item_id=ii.id),0)::numeric(18,6)::text AS expired_stock_qty,
              COALESCE((SELECT SUM(max(COALESCE(lot_balance.on_hand_qty_base,0),0)) FILTER (WHERE il.expiry_date BETWEEN (now() AT TIME ZONE o.timezone_name)::date AND (now() AT TIME ZONE o.timezone_name)::date + 30) FROM gcims.inventory_lots il JOIN gcims.stock_locations expiry_location ON expiry_location.company_id=il.company_id AND expiry_location.outlet_id=$2 AND expiry_location.id=il.stock_location_id AND expiry_location.is_active LEFT JOIN gcims.v_stock_on_hand lot_balance ON lot_balance.company_id=il.company_id AND lot_balance.outlet_id=expiry_location.outlet_id AND lot_balance.stock_location_id=il.stock_location_id AND lot_balance.inventory_item_id=il.inventory_item_id AND lot_balance.lot_id=il.id WHERE ii.track_expiry AND il.company_id=ii.company_id AND il.inventory_item_id=ii.id),0)::numeric(18,6)::text AS expiring_soon_stock_qty,
              COALESCE((SELECT json_group_array(json_object('id',t.stock_location_id,'code',t.location_code,'name',t.location_name,'type',t.location_type,'quantity',t.qty)) FROM (SELECT sl.id AS stock_location_id,sl.code AS location_code,sl.name AS location_name,sl.location_type,COALESCE(SUM(soh.on_hand_qty_base),0)::text AS qty FROM gcims.stock_locations sl LEFT JOIN gcims.v_stock_on_hand soh ON soh.company_id=sl.company_id AND soh.outlet_id=sl.outlet_id AND soh.stock_location_id=sl.id AND soh.inventory_item_id=ii.id WHERE sl.company_id=ii.company_id AND sl.outlet_id=$2 AND sl.is_active GROUP BY sl.id ORDER BY sl.name) t),'[]') AS stock_by_location
         FROM gcims.inventory_items ii
         JOIN gcims.uoms u ON u.id=ii.base_uom_id
         JOIN gcims.outlets o ON o.company_id=ii.company_id AND o.id=$2
         LEFT JOIN gcims.inventory_categories ic ON ic.company_id=ii.company_id AND ic.id=ii.category_id
        WHERE ii.company_id=$1
          AND ($3::text IS NULL OR ii.name ILIKE '%'||$3||'%' OR ii.sku ILIKE '%'||$3||'%' OR ic.name ILIKE '%'||$3||'%')
        GROUP BY ii.id,u.code,ic.name
        ORDER BY ii.is_active DESC,ii.name,ii.sku
        LIMIT 300`,
      [companyId, outletId, parsed.data.q || null]
    );
    return { data: result.rows.map((row) => {
      const onHand = Number(row.on_hand_qty_base);
      const minimum = Number(row.minimum_stock_base);
      return { ...row, on_hand_qty_base: row.on_hand_qty_base, minimum_stock_base: row.minimum_stock_base,
        safety_stock_base: row.safety_stock_base, active_location_count: Number(row.active_location_count),
        stock_by_location: typeof row.stock_by_location === 'string' ? JSON.parse(row.stock_by_location) : (row.stock_by_location ?? []),
        expired_stock_qty: row.expired_stock_qty, expiring_soon_stock_qty: row.expiring_soon_stock_qty,
        earliest_stock_expiry_date: row.earliest_stock_expiry_date, next_expiry_date: row.next_expiry_date,
        stock_status: !row.is_active ? 'inactive' : minimum > 0 && onHand < minimum ? 'low' : 'okay' };
    }) };
  });

  app.get('/admin/inventory/ledger', { preHandler: [app.authenticate, app.requirePermission('admin.inventory.read')] }, async (request) => {
    const parsed = LedgerQuery.safeParse(request.query);
    if (!parsed.success) throw badRequest('Parameter ledger tidak valid.', parsed.error.issues);
    const { companyId, outletId } = request.gcims;
    const { from, to, q, stock_location_id: locationId, movement_type: movementType, limit, offset } = parsed.data;
    if (from && to && from > to) throw badRequest('Rentang tanggal ledger tidak valid.');
    if (from && to && (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000 > 366) {
      throw badRequest('Rentang ledger maksimal 367 hari.');
    }
    const [ledgerResult, locationResult] = await Promise.all([
      db.query(
        `WITH ledger_balances AS (
           SELECT id,
                  SUM(quantity_delta_base) OVER (
                    PARTITION BY company_id,outlet_id,inventory_item_id,stock_location_id,lot_id
                    ORDER BY occurred_at,id ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
                  )::text AS balance_after_base
             FROM gcims.stock_ledger
            WHERE company_id=$1 AND outlet_id=$2
         )
         SELECT l.id,l.occurred_at,l.movement_type,l.quantity_delta_base::text,
                balances.balance_after_base,
                l.source_type,l.source_id,l.reason,
                ii.id AS inventory_item_id,ii.sku,ii.name AS item_name,u.code AS base_uom_code,
                sl.id AS stock_location_id,sl.name AS stock_location_name,
                il.lot_code,il.expiry_date::text AS expiry_date,
                actor.full_name AS actor_name,
                COUNT(*) OVER()::integer AS total_count
           FROM gcims.stock_ledger l
           JOIN ledger_balances balances ON balances.id=l.id
           JOIN gcims.outlets o ON o.company_id=l.company_id AND o.id=l.outlet_id
           JOIN gcims.inventory_items ii ON ii.company_id=l.company_id AND ii.id=l.inventory_item_id
           JOIN gcims.uoms u ON u.id=ii.base_uom_id
           JOIN gcims.stock_locations sl ON sl.company_id=l.company_id AND sl.outlet_id=l.outlet_id AND sl.id=l.stock_location_id
           LEFT JOIN gcims.inventory_lots il ON il.company_id=l.company_id AND il.inventory_item_id=l.inventory_item_id
             AND il.stock_location_id=l.stock_location_id AND il.id=l.lot_id
           LEFT JOIN gcims.users actor ON actor.id=l.actor_user_id
          WHERE l.company_id=$1 AND l.outlet_id=$2
            AND ($3::date IS NULL OR l.occurred_at >= ($3::date::timestamp AT TIME ZONE o.timezone_name))
            AND ($4::date IS NULL OR l.occurred_at < (($4::date + 1)::timestamp AT TIME ZONE o.timezone_name))
            AND ($5::uuid IS NULL OR l.stock_location_id=$5)
            AND ($6::text IS NULL OR l.movement_type=$6)
            AND ($7::text IS NULL OR ii.name ILIKE '%'||$7||'%' OR ii.sku ILIKE '%'||$7||'%' OR il.lot_code ILIKE '%'||$7||'%')
          ORDER BY l.occurred_at DESC,l.id DESC
          LIMIT $8 OFFSET $9`,
        [companyId,outletId,from??null,to??null,locationId??null,movementType??null,q||null,limit,offset]
      ),
      db.query(
        `SELECT id,name,code FROM gcims.stock_locations
          WHERE company_id=$1 AND outlet_id=$2 AND is_active ORDER BY name`, [companyId,outletId]
      )
    ]);
    return {
      data: ledgerResult.rows.map(({ total_count, ...row }) => row),
      total: Number(ledgerResult.rows[0]?.total_count ?? 0), limit, offset,
      locations: locationResult.rows
    };
  });

  app.get('/admin/inventory/ledger/export', { preHandler: [app.authenticate, app.requirePermission('admin.inventory.read')] }, async (request, reply) => {
    const parsed = LedgerFilters.safeParse(request.query);
    if (!parsed.success) throw badRequest('Parameter ekspor ledger tidak valid.', parsed.error.issues);
    const { companyId, outletId } = request.gcims;
    const { from, to, q, stock_location_id: locationId, movement_type: movementType } = parsed.data;
    if (from && to && from > to) throw badRequest('Rentang tanggal ledger tidak valid.');
    if (from && to && (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000 > 366) {
      throw badRequest('Rentang ledger maksimal 367 hari.');
    }

    const result = await db.query(
      `WITH ledger_balances AS (
         SELECT id,
                SUM(quantity_delta_base) OVER (
                  PARTITION BY company_id,outlet_id,inventory_item_id,stock_location_id,lot_id
                  ORDER BY occurred_at,id ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
                )::text AS balance_after_base
           FROM gcims.stock_ledger
          WHERE company_id=$1 AND outlet_id=$2
       )
       SELECT l.occurred_at,l.movement_type,l.quantity_delta_base::text,
              balances.balance_after_base,
              l.source_type,l.source_id,l.reason,
              ii.sku,ii.name AS item_name,u.code AS base_uom_code,
              sl.name AS stock_location_name,il.lot_code,il.expiry_date::text AS expiry_date,
              actor.full_name AS actor_name
         FROM gcims.stock_ledger l
         JOIN ledger_balances balances ON balances.id=l.id
         JOIN gcims.outlets o ON o.company_id=l.company_id AND o.id=l.outlet_id
         JOIN gcims.inventory_items ii ON ii.company_id=l.company_id AND ii.id=l.inventory_item_id
         JOIN gcims.uoms u ON u.id=ii.base_uom_id
         JOIN gcims.stock_locations sl ON sl.company_id=l.company_id AND sl.outlet_id=l.outlet_id AND sl.id=l.stock_location_id
         LEFT JOIN gcims.inventory_lots il ON il.company_id=l.company_id AND il.inventory_item_id=l.inventory_item_id
           AND il.stock_location_id=l.stock_location_id AND il.id=l.lot_id
         LEFT JOIN gcims.users actor ON actor.id=l.actor_user_id
        WHERE l.company_id=$1 AND l.outlet_id=$2
          AND ($3::date IS NULL OR l.occurred_at >= ($3::date::timestamp AT TIME ZONE o.timezone_name))
          AND ($4::date IS NULL OR l.occurred_at < (($4::date + 1)::timestamp AT TIME ZONE o.timezone_name))
          AND ($5::uuid IS NULL OR l.stock_location_id=$5)
          AND ($6::text IS NULL OR l.movement_type=$6)
          AND ($7::text IS NULL OR ii.name ILIKE '%'||$7||'%' OR ii.sku ILIKE '%'||$7||'%' OR il.lot_code ILIKE '%'||$7||'%')
        ORDER BY l.occurred_at DESC,l.id DESC
        LIMIT 10001`,
      [companyId,outletId,from??null,to??null,locationId??null,movementType??null,q||null]
    );
    if (result.rows.length > 10000) {
      throw badRequest('Hasil ekspor melebihi 10.000 baris. Persempit rentang tanggal atau gunakan filter item/lokasi.');
    }
    const fromPart = from ?? 'semua';
    const toPart = to ?? 'semua';
    reply.header('cache-control', 'no-store');
    reply.header('content-disposition', `attachment; filename="gcims-ledger-${fromPart}-${toPart}.csv"`);
    return reply.type('text/csv; charset=utf-8').send(stockLedgerCsv(result.rows));
  });

}
