import { z } from 'zod';
import { db, withTransaction } from '../lib/db.js';
import { badRequest, notFound } from '../lib/errors.js';
import { DateOnly, reportRange, ReportFilters } from './admin-shared.js';

const ExpenseCreate = z.object({
  expense_date: DateOnly,
  category: z.string().trim().min(1).max(60),
  amount: z.number().int().positive(),
  note: z.string().trim().max(240).nullable().optional()
});

const ExpenseUpdate = ExpenseCreate.partial().superRefine((value, ctx) => {
  if (!Object.keys(value).length) ctx.addIssue({ code: 'custom', message: 'Tidak ada field yang diubah.' });
});

export async function registerAdminExpenses(app) {
  app.get('/admin/expenses', { preHandler: [app.authenticate, app.requirePermission('admin.sales.read')] }, async (request) => {
    const parsed = ReportFilters.safeParse(request.query);
    if (!parsed.success) throw badRequest('Parameter pengeluaran tidak valid.', parsed.error.issues);
    const { companyId, outletId } = request.gcims;
    const range = await reportRange(companyId, outletId, parsed.data);
    const result = await db.query(
      `SELECT e.id,e.expense_date,e.category,e.amount,e.note,e.created_at,u.full_name AS recorded_by
         FROM gcims.expenses e LEFT JOIN gcims.users u ON u.id = e.user_id
        WHERE e.company_id = $1 AND e.outlet_id = $2 AND e.expense_date BETWEEN $3 AND $4
        ORDER BY e.expense_date DESC, e.created_at DESC, e.id DESC LIMIT 500`,
      [companyId, outletId, range.from, range.to]);
    const total = result.rows.reduce((sum, row) => sum + Number(row.amount), 0);
    return { from: range.from, to: range.to, total_amount: total, data: result.rows.map((row) => ({ ...row, amount: Number(row.amount) })) };
  });

  app.post('/admin/expenses', { preHandler: [app.authenticate, app.requirePermission('admin.expenses.write')] }, async (request, reply) => {
    const parsed = ExpenseCreate.safeParse(request.body);
    if (!parsed.success) throw badRequest('Data pengeluaran tidak valid.', parsed.error.issues);
    const { companyId, outletId, userId } = request.gcims;
    const created = await withTransaction(async (client) => {
      const row = await client.query(
        `INSERT INTO gcims.expenses (company_id,outlet_id,user_id,expense_date,category,amount,note)
         VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
        [companyId, outletId, userId, parsed.data.expense_date, parsed.data.category, parsed.data.amount, parsed.data.note ?? null]);
      const expense = row.rows[0];
      await client.query(
        `INSERT INTO gcims.audit_logs (company_id,outlet_id,actor_user_id,action,entity_type,entity_id,after_data)
         VALUES ($1,$2,$3,'admin.expense.created','expense',$4,jsonb_build_object('amount',$5::bigint,'category',$6::text,'expense_date',$7::text))`,
        [companyId, outletId, userId, expense.id, expense.amount, expense.category, expense.expense_date]);
      return expense;
    });
    return reply.code(201).send({ expense: { ...created, amount: Number(created.amount) } });
  });

  app.patch('/admin/expenses/:expenseId', { preHandler: [app.authenticate, app.requirePermission('admin.expenses.write')] }, async (request) => {
    const parsed = ExpenseUpdate.safeParse(request.body);
    if (!parsed.success) throw badRequest('Data pengeluaran tidak valid.', parsed.error.issues);
    const { companyId, outletId, userId } = request.gcims;
    return withTransaction(async (client) => {
      const fields = [];
      const params = [];
      let idx = 4;
      for (const [column, value] of Object.entries(parsed.data)) {
        if (value !== undefined) { fields.push(`${column}=$${idx}`); params.push(value); idx += 1; }
      }
      const row = await client.query(
        `UPDATE gcims.expenses SET ${fields.join(', ')}, updated_at = now()
          WHERE company_id = $1 AND outlet_id = $2 AND id = $3 RETURNING *`,
        [companyId, outletId, request.params.expenseId, ...params]);
      if (!row.rowCount) throw notFound('Pengeluaran tidak ditemukan.');
      const expense = row.rows[0];
      await client.query(
        `INSERT INTO gcims.audit_logs (company_id,outlet_id,actor_user_id,action,entity_type,entity_id,after_data)
         VALUES ($1,$2,$3,'admin.expense.updated','expense',$4,jsonb_build_object('amount',$5::bigint,'category',$6::text,'expense_date',$7::text))`,
        [companyId, outletId, userId, expense.id, expense.amount, expense.category, expense.expense_date]);
      return { expense: { ...expense, amount: Number(expense.amount) } };
    });
  });

  app.delete('/admin/expenses/:expenseId', { preHandler: [app.authenticate, app.requirePermission('admin.expenses.write')] }, async (request) => {
    const { companyId, outletId, userId } = request.gcims;
    return withTransaction(async (client) => {
      const existing = await client.query(
        `SELECT * FROM gcims.expenses WHERE company_id = $1 AND outlet_id = $2 AND id = $3 FOR UPDATE`,
        [companyId, outletId, request.params.expenseId]);
      if (!existing.rowCount) throw notFound('Pengeluaran tidak ditemukan.');
      const expense = existing.rows[0];
      await client.query('DELETE FROM gcims.expenses WHERE company_id = $1 AND outlet_id = $2 AND id = $3',
        [companyId, outletId, expense.id]);
      await client.query(
        `INSERT INTO gcims.audit_logs (company_id,outlet_id,actor_user_id,action,entity_type,entity_id,after_data)
         VALUES ($1,$2,$3,'admin.expense.deleted','expense',$4,jsonb_build_object('amount',$5::bigint,'category',$6::text,'expense_date',$7::text))`,
        [companyId, outletId, userId, expense.id, expense.amount, expense.category, expense.expense_date]);
      return { ok: true };
    });
  });

}
