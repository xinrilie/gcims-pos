import { z } from 'zod';
import { db } from '../lib/db.js';
import { badRequest } from '../lib/errors.js';

export const DateOnly = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((value) => {
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed.valueOf()) && parsed.toISOString().slice(0, 10) === value;
});

export async function reportRange(companyId, outletId, query) {
  const { rows } = await db.query(
    `SELECT (now() AT TIME ZONE timezone_name)::date::text AS today
       FROM gcims.outlets WHERE company_id=$1 AND id=$2`, [companyId, outletId]
  );
  const today = rows[0]?.today;
  const from = query.from ?? today;
  const to = query.to ?? today;
  if (!from || !to || from > to) throw badRequest('Rentang tanggal laporan tidak valid.');
  const days = (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000;
  if (days > 92) throw badRequest('Rentang laporan maksimal 93 hari.');
  return { from, to };
}

export const ReportFilters = z.object({
  from: DateOnly.optional(), to: DateOnly.optional(),
  cashier_id: z.string().uuid().optional()
});

export const ReportQuery = ReportFilters.extend({
  limit: z.coerce.number().int().min(1).max(200).default(100)
});
