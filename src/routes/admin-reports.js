import { db } from '../lib/db.js';
import { badRequest } from '../lib/errors.js';
import { cashierShiftCsv, salesReportCsv } from '../lib/csv.js';
import { reportRange, ReportFilters, ReportQuery } from './admin-shared.js';

export async function registerAdminReports(app) {
  app.get('/admin/sales', { preHandler: [app.authenticate, app.requirePermission('admin.sales.read')] }, async (request) => {
    const parsed = ReportQuery.safeParse(request.query);
    if (!parsed.success) throw badRequest('Parameter laporan penjualan tidak valid.', parsed.error.issues);
    const { companyId,outletId }=request.gcims;
    const range=await reportRange(companyId,outletId,parsed.data);
    const params=[companyId,outletId,range.from,range.to,parsed.data.cashier_id??null];
    const [summary,rows]=await Promise.all([
      db.query(
        `SELECT COUNT(DISTINCT p.order_id)::integer AS transaction_count,
                COALESCE(SUM(p.amount),0)::bigint AS paid_amount,
                COALESCE(SUM(p.cash_received_amount) FILTER (WHERE p.method='cash'),0)::bigint AS cash_received_amount,
                COALESCE(SUM(p.cash_change_amount) FILTER (WHERE p.method='cash'),0)::bigint AS cash_change_amount,
                COALESCE((SELECT SUM(amount) FROM gcims.expenses WHERE company_id=$1 AND outlet_id=$2 AND expense_date BETWEEN $3 AND $4),0)::bigint AS expenses_amount
           FROM gcims.payments p JOIN gcims.sales_orders o ON o.company_id=p.company_id AND o.id=p.order_id
           JOIN gcims.outlets outlet ON outlet.company_id=o.company_id AND outlet.id=o.outlet_id
          WHERE p.company_id=$1 AND o.outlet_id=$2 AND p.status='succeeded'
            AND (p.confirmed_at AT TIME ZONE outlet.timezone_name)::date BETWEEN $3::date AND $4::date
            AND ($5::uuid IS NULL OR o.cashier_user_id=$5)`,params),
      db.query(
        `SELECT p.id AS payment_id,p.payment_number,p.method,p.amount,p.cash_received_amount,p.cash_change_amount,p.confirmed_at,
                o.id AS order_id,o.order_number,o.order_type,o.table_label,o.status AS order_status,
                COALESCE(u.full_name,'Kasir tidak diketahui') AS cashier_name,o.cashier_user_id,
                items.item_quantity,items.item_summary
           FROM gcims.payments p JOIN gcims.sales_orders o ON o.company_id=p.company_id AND o.id=p.order_id
           JOIN gcims.outlets outlet ON outlet.company_id=o.company_id AND outlet.id=o.outlet_id
           LEFT JOIN gcims.users u ON u.id=o.cashier_user_id
           LEFT JOIN (
             SELECT soi.company_id, soi.order_id,
                    COALESCE(SUM(soi.quantity),0)::numeric(18,3)::text AS item_quantity,
                    COALESCE((SELECT group_concat(t.txt, char(10)) FROM (SELECT soi2.menu_name_snapshot || ' - ' || soi2.variant_name_snapshot || ' × ' || replace(soi2.quantity, '.', ',') AS txt FROM gcims.sales_order_items soi2 WHERE soi2.company_id = soi.company_id AND soi2.order_id = soi.order_id ORDER BY soi2.line_no) t),'') AS item_summary
               FROM gcims.sales_order_items soi
              GROUP BY soi.company_id, soi.order_id
           ) items ON items.company_id = o.company_id AND items.order_id = o.id
          WHERE p.company_id=$1 AND o.outlet_id=$2 AND p.status='succeeded'
            AND (p.confirmed_at AT TIME ZONE outlet.timezone_name)::date BETWEEN $3::date AND $4::date
            AND ($5::uuid IS NULL OR o.cashier_user_id=$5)
          ORDER BY p.confirmed_at DESC,p.id DESC LIMIT $6`,[...params,parsed.data.limit])
    ]);
    return { from:range.from,to:range.to,summary:{transaction_count:Number(summary.rows[0].transaction_count),paid_amount:Number(summary.rows[0].paid_amount),cash_received_amount:Number(summary.rows[0].cash_received_amount),cash_change_amount:Number(summary.rows[0].cash_change_amount),expenses_amount:Number(summary.rows[0].expenses_amount),net_amount:Number(summary.rows[0].paid_amount)-Number(summary.rows[0].expenses_amount)},data:rows.rows.map((row)=>({...row,amount:Number(row.amount),cash_received_amount:row.cash_received_amount==null?null:Number(row.cash_received_amount),cash_change_amount:row.cash_change_amount==null?null:Number(row.cash_change_amount)})) };
  });

  app.get('/admin/sales/export', { preHandler: [app.authenticate, app.requirePermission('admin.sales.read')] }, async (request, reply) => {
    const parsed = ReportFilters.safeParse(request.query);
    if (!parsed.success) throw badRequest('Parameter ekspor penjualan tidak valid.', parsed.error.issues);
    const { companyId, outletId } = request.gcims;
    const range = await reportRange(companyId, outletId, parsed.data);
    const result = await db.query(
      `SELECT p.payment_number,p.method,p.amount::text,p.cash_received_amount::text,p.cash_change_amount::text,p.confirmed_at,
              o.order_number,o.order_type,o.table_label,o.status AS order_status,
              COALESCE(u.full_name,'Kasir tidak diketahui') AS cashier_name,
              items.item_quantity,items.item_summary
         FROM gcims.payments p
         JOIN gcims.sales_orders o ON o.company_id=p.company_id AND o.id=p.order_id
         JOIN gcims.outlets outlet ON outlet.company_id=o.company_id AND outlet.id=o.outlet_id
         LEFT JOIN gcims.users u ON u.id=o.cashier_user_id
         LEFT JOIN (
           SELECT soi.company_id, soi.order_id,
                  COALESCE(SUM(soi.quantity),0)::numeric(18,3)::text AS item_quantity,
                  COALESCE((SELECT group_concat(t.txt, char(10)) FROM (SELECT soi2.menu_name_snapshot || ' - ' || soi2.variant_name_snapshot || ' × ' || replace(soi2.quantity, '.', ',') AS txt FROM gcims.sales_order_items soi2 WHERE soi2.company_id = soi.company_id AND soi2.order_id = soi.order_id ORDER BY soi2.line_no) t),'') AS item_summary
             FROM gcims.sales_order_items soi
            GROUP BY soi.company_id, soi.order_id
         ) items ON items.company_id = o.company_id AND items.order_id = o.id
        WHERE p.company_id=$1 AND o.outlet_id=$2 AND p.status='succeeded'
          AND (p.confirmed_at AT TIME ZONE outlet.timezone_name)::date BETWEEN $3::date AND $4::date
          AND ($5::uuid IS NULL OR o.cashier_user_id=$5)
        ORDER BY p.confirmed_at DESC,p.id DESC
        LIMIT 10001`,
      [companyId,outletId,range.from,range.to,parsed.data.cashier_id??null]
    );
    if (result.rows.length > 10000) {
      throw badRequest('Hasil ekspor melebihi 10.000 transaksi. Persempit rentang tanggal atau pilih kasir tertentu.');
    }
    reply.header('cache-control', 'no-store');
    reply.header('content-disposition', `attachment; filename="gcims-penjualan-${range.from}-${range.to}.csv"`);
    return reply.type('text/csv; charset=utf-8').send(salesReportCsv(result.rows));
  });

  app.get('/admin/shifts', { preHandler: [app.authenticate, app.requirePermission('admin.sales.read')] }, async (request) => {
    const parsed=ReportQuery.safeParse(request.query);
    if(!parsed.success) throw badRequest('Parameter rekap shift tidak valid.',parsed.error.issues);
    const {companyId,outletId}=request.gcims;
    const range=await reportRange(companyId,outletId,parsed.data);
    const result=await db.query(
      `SELECT s.id,s.status,s.opened_at,s.closed_at,s.opening_cash_amount,s.closing_cash_amount,
              COALESCE(s.expected_cash_amount,s.opening_cash_amount+COALESCE((SELECT SUM(amount) FILTER (WHERE event_type='cash_in') FROM gcims.cash_drawer_events WHERE company_id=s.company_id AND cashier_shift_id=s.id),0)-COALESCE((SELECT SUM(amount) FILTER (WHERE event_type='cash_out') FROM gcims.cash_drawer_events WHERE company_id=s.company_id AND cashier_shift_id=s.id),0)+COALESCE((SELECT SUM(p.amount) FROM gcims.sales_orders o JOIN gcims.payments p ON p.company_id=o.company_id AND p.order_id=o.id WHERE o.company_id=s.company_id AND o.cashier_shift_id=s.id AND p.method='cash' AND p.status='succeeded'),0))::bigint AS expected_cash_amount,
              s.variance_amount,s.closing_note,u.id AS cashier_id,u.full_name AS cashier_name,
              COALESCE((SELECT SUM(amount) FILTER (WHERE event_type='cash_in') FROM gcims.cash_drawer_events WHERE company_id=s.company_id AND cashier_shift_id=s.id),0)::bigint AS cash_in_amount,COALESCE((SELECT SUM(amount) FILTER (WHERE event_type='cash_out') FROM gcims.cash_drawer_events WHERE company_id=s.company_id AND cashier_shift_id=s.id),0)::bigint AS cash_out_amount,
              COALESCE((SELECT SUM(p.amount) FROM gcims.sales_orders o JOIN gcims.payments p ON p.company_id=o.company_id AND p.order_id=o.id WHERE o.company_id=s.company_id AND o.cashier_shift_id=s.id AND p.method='cash' AND p.status='succeeded'),0)::bigint AS cash_sales_amount
         FROM gcims.cashier_shifts s JOIN gcims.users u ON u.id=s.cashier_user_id
         JOIN gcims.outlets outlet ON outlet.company_id=s.company_id AND outlet.id=s.outlet_id
        WHERE s.company_id=$1 AND s.outlet_id=$2
          AND (s.opened_at AT TIME ZONE outlet.timezone_name)::date BETWEEN $3::date AND $4::date
          AND ($5::uuid IS NULL OR s.cashier_user_id=$5)
        ORDER BY s.opened_at DESC,s.id DESC LIMIT $6`,
      [companyId,outletId,range.from,range.to,parsed.data.cashier_id??null,parsed.data.limit]
    );
    const data=result.rows.map((row)=>Object.fromEntries(Object.entries(row).map(([key,value])=>[key,value!=null&&/amount$/.test(key)?Number(value):value])));
    return {from:range.from,to:range.to,summary:{total:data.length,open:data.filter((x)=>x.status==='open').length,closed:data.filter((x)=>x.status==='closed').length,total_variance:data.filter((x)=>x.variance_amount!=null).reduce((sum,x)=>sum+Number(x.variance_amount),0)},data};
  });

  app.get('/admin/shifts/export', { preHandler: [app.authenticate, app.requirePermission('admin.sales.read')] }, async (request, reply) => {
    const parsed = ReportFilters.safeParse(request.query);
    if (!parsed.success) throw badRequest('Parameter ekspor rekap shift tidak valid.', parsed.error.issues);
    const { companyId, outletId } = request.gcims;
    const range = await reportRange(companyId, outletId, parsed.data);
    const result = await db.query(
      `SELECT s.status,s.opened_at,s.closed_at,s.opening_cash_amount::text,s.closing_cash_amount::text,
              COALESCE(s.expected_cash_amount,s.opening_cash_amount+COALESCE((SELECT SUM(amount) FILTER (WHERE event_type='cash_in') FROM gcims.cash_drawer_events WHERE company_id=s.company_id AND cashier_shift_id=s.id),0)-COALESCE((SELECT SUM(amount) FILTER (WHERE event_type='cash_out') FROM gcims.cash_drawer_events WHERE company_id=s.company_id AND cashier_shift_id=s.id),0)+COALESCE((SELECT SUM(p.amount) FROM gcims.sales_orders o JOIN gcims.payments p ON p.company_id=o.company_id AND p.order_id=o.id WHERE o.company_id=s.company_id AND o.cashier_shift_id=s.id AND p.method='cash' AND p.status='succeeded'),0))::text AS expected_cash_amount,
              s.variance_amount::text,s.closing_note,u.full_name AS cashier_name,
              COALESCE((SELECT SUM(amount) FILTER (WHERE event_type='cash_in') FROM gcims.cash_drawer_events WHERE company_id=s.company_id AND cashier_shift_id=s.id),0)::text AS cash_in_amount,COALESCE((SELECT SUM(amount) FILTER (WHERE event_type='cash_out') FROM gcims.cash_drawer_events WHERE company_id=s.company_id AND cashier_shift_id=s.id),0)::text AS cash_out_amount,
              COALESCE((SELECT SUM(p.amount) FROM gcims.sales_orders o JOIN gcims.payments p ON p.company_id=o.company_id AND p.order_id=o.id WHERE o.company_id=s.company_id AND o.cashier_shift_id=s.id AND p.method='cash' AND p.status='succeeded'),0)::text AS cash_sales_amount
         FROM gcims.cashier_shifts s JOIN gcims.users u ON u.id=s.cashier_user_id
         JOIN gcims.outlets outlet ON outlet.company_id=s.company_id AND outlet.id=s.outlet_id
        WHERE s.company_id=$1 AND s.outlet_id=$2
          AND (s.opened_at AT TIME ZONE outlet.timezone_name)::date BETWEEN $3::date AND $4::date
          AND ($5::uuid IS NULL OR s.cashier_user_id=$5)
        ORDER BY s.opened_at DESC,s.id DESC LIMIT 10001`,
      [companyId,outletId,range.from,range.to,parsed.data.cashier_id??null]
    );
    if (result.rows.length > 10000) {
      throw badRequest('Hasil ekspor melebihi 10.000 shift. Persempit rentang tanggal atau pilih kasir tertentu.');
    }
    reply.header('cache-control', 'no-store');
    reply.header('content-disposition', `attachment; filename="gcims-rekap-shift-${range.from}-${range.to}.csv"`);
    return reply.type('text/csv; charset=utf-8').send(cashierShiftCsv(result.rows));
  });

  app.get('/admin/dashboard', { preHandler: [app.authenticate, app.requirePermission('admin.dashboard.read')] }, async (request) => {
    const { companyId, outletId } = request.gcims;
    const result = await db.query(
      `WITH scope AS (
         SELECT timezone_name,name AS outlet_name FROM gcims.outlets WHERE company_id=$1 AND id=$2
       ), item_balances AS (
         SELECT ii.id, ii.sku, ii.name, ii.minimum_stock_base,
                COALESCE(SUM(soh.on_hand_qty_base),0) AS on_hand_qty_base,
                u.code AS base_uom_code
           FROM gcims.inventory_items ii
           JOIN gcims.uoms u ON u.id=ii.base_uom_id
           LEFT JOIN gcims.v_stock_on_hand soh
             ON soh.company_id=ii.company_id AND soh.outlet_id=$2 AND soh.inventory_item_id=ii.id
          WHERE ii.company_id=$1 AND ii.is_active
          GROUP BY ii.id,u.code
       ), today_orders AS (
         SELECT so.id,so.grand_total_amount
           FROM gcims.sales_orders so CROSS JOIN scope
          WHERE so.company_id=$1 AND so.outlet_id=$2
            AND so.confirmed_at IS NOT NULL
            AND (so.confirmed_at AT TIME ZONE scope.timezone_name)::date = (now() AT TIME ZONE scope.timezone_name)::date
            AND EXISTS (SELECT 1 FROM gcims.payments p WHERE p.company_id=so.company_id AND p.order_id=so.id AND p.status='succeeded')
       )
       SELECT (SELECT COUNT(*) FROM today_orders)::integer AS completed_transactions,
              (SELECT outlet_name FROM scope) AS outlet_name,
              COALESCE((SELECT SUM(grand_total_amount) FROM today_orders),0)::bigint AS gross_sales_amount,
              COALESCE((SELECT SUM(e.amount) FROM gcims.expenses e CROSS JOIN scope WHERE e.company_id=$1 AND e.outlet_id=$2 AND e.expense_date = (now() AT TIME ZONE scope.timezone_name)::date::text),0)::bigint AS expenses_today_amount,
              (SELECT COUNT(*) FROM item_balances)::integer AS active_inventory_items,
              (SELECT COUNT(*) FROM item_balances WHERE minimum_stock_base > 0 AND on_hand_qty_base < minimum_stock_base)::integer AS low_stock_items,
              (SELECT COUNT(*) FROM gcims.stock_locations WHERE company_id=$1 AND outlet_id=$2 AND is_active)::integer AS active_stock_locations,
              COALESCE((SELECT json_group_array(json_object('id',id,'sku',sku,'name',name,'on_hand_qty_base',on_hand_qty_base::text,'minimum_stock_base',minimum_stock_base::text,'base_uom_code',base_uom_code))
                FROM (SELECT id,sku,name,on_hand_qty_base,minimum_stock_base,base_uom_code FROM item_balances WHERE minimum_stock_base > 0 AND on_hand_qty_base < minimum_stock_base ORDER BY (on_hand_qty_base / NULLIF(minimum_stock_base,0)),name)), '[]') AS low_stock_list`,
      [companyId, outletId]
    );
    const row = result.rows[0];
    return { data: {
      outlet_name: row.outlet_name,
      completed_transactions: Number(row.completed_transactions),
      gross_sales_amount: Number(row.gross_sales_amount),
      expenses_today_amount: Number(row.expenses_today_amount),
      net_today_amount: Number(row.gross_sales_amount) - Number(row.expenses_today_amount),
      active_inventory_items: Number(row.active_inventory_items),
      low_stock_items: Number(row.low_stock_items),
      active_stock_locations: Number(row.active_stock_locations),
      low_stock_list: typeof row.low_stock_list === 'string' ? JSON.parse(row.low_stock_list) : (row.low_stock_list ?? [])
    } };
  });

}
