import { z } from 'zod';
import { db, withTransaction } from '../lib/db.js';
import { badRequest, conflict, notFound } from '../lib/errors.js';

const RecipeUpdate = z.object({
  items: z.array(z.object({
    inventory_item_id: z.string().uuid(),
    quantity_base: z.coerce.number().finite().positive().max(1_000_000_000),
    preparation_note: z.string().trim().max(300).optional().default('')
  })).min(1).max(50)
});

const MenuCreate = z.object({
  code: z.string().trim().toUpperCase().regex(/^[A-Z0-9._-]{3,60}$/),
  name: z.string().trim().min(2).max(160),
  category_id: z.string().uuid(),
  price_amount: z.coerce.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
  product_type: z.enum(['prepared','retail']).default('prepared'),
  retail_inventory_item_id: z.string().uuid().optional(),
  retail_quantity_base: z.coerce.number().finite().positive().max(1_000_000_000).default(1)
});

export async function registerAdminMenus(app) {
  app.get('/admin/menus', { preHandler: [app.authenticate, app.requirePermission('admin.menu.read')] }, async (request) => {
    const { companyId, outletId } = request.gcims;
    const [menuResult, ingredientResult, categoryResult] = await Promise.all([
      db.query(
        `SELECT m.id AS menu_id,m.code AS menu_code,m.name AS menu_name,m.description,m.is_active AS menu_active,
                mc.name AS category_name,mv.id AS variant_id,mv.code AS variant_code,mv.name AS variant_name,
                mv.is_active AS variant_active,COALESCE(omv.price_amount,mv.price_amount)::text AS price_amount,
                mv.is_test_price,mv.product_type,mv.retail_inventory_item_id,
                mv.retail_quantity_base::text AS retail_quantity_base,
                retail_item.sku AS retail_item_sku,retail_item.name AS retail_item_name,
                retail_uom.code AS retail_item_uom_code,retail_item.is_active AS retail_item_active,
                COALESCE(omv.is_available,TRUE) AS outlet_available,r.id AS recipe_id,
                (SELECT rv0.id FROM gcims.recipe_versions rv0 WHERE rv0.company_id=r.company_id AND rv0.recipe_id=r.id AND rv0.status='active' AND rv0.effective_from<=now() AND (rv0.effective_to IS NULL OR rv0.effective_to>now()) ORDER BY rv0.effective_from DESC LIMIT 1) AS version_id,(SELECT rv0.version_no FROM gcims.recipe_versions rv0 WHERE rv0.company_id=r.company_id AND rv0.recipe_id=r.id AND rv0.status='active' AND rv0.effective_from<=now() AND (rv0.effective_to IS NULL OR rv0.effective_to>now()) ORDER BY rv0.effective_from DESC LIMIT 1) AS version_no,(SELECT rv0.effective_from FROM gcims.recipe_versions rv0 WHERE rv0.company_id=r.company_id AND rv0.recipe_id=r.id AND rv0.status='active' AND rv0.effective_from<=now() AND (rv0.effective_to IS NULL OR rv0.effective_to>now()) ORDER BY rv0.effective_from DESC LIMIT 1) AS effective_from,(SELECT rv0.notes FROM gcims.recipe_versions rv0 WHERE rv0.company_id=r.company_id AND rv0.recipe_id=r.id AND rv0.status='active' AND rv0.effective_from<=now() AND (rv0.effective_to IS NULL OR rv0.effective_to>now()) ORDER BY rv0.effective_from DESC LIMIT 1) AS version_notes,
                COALESCE((SELECT json_group_array(json_object('inventory_item_id',t.inventory_item_id,'sku',t.sku,'item_name',t.item_name,'quantity_base',t.quantity_base,'uom_code',t.uom_code,'preparation_note',t.preparation_note)) FROM (SELECT ii.id AS inventory_item_id,ii.sku,ii.name AS item_name,ri.quantity_base::text AS quantity_base,u.code AS uom_code,ri.preparation_note FROM gcims.recipe_items ri JOIN gcims.inventory_items ii ON ii.company_id=ri.company_id AND ii.id=ri.inventory_item_id JOIN gcims.uoms u ON u.id=ii.base_uom_id WHERE ri.company_id=m.company_id AND ri.recipe_version_id=(SELECT rv0.id FROM gcims.recipe_versions rv0 WHERE rv0.company_id=r.company_id AND rv0.recipe_id=r.id AND rv0.status='active' AND rv0.effective_from<=now() AND (rv0.effective_to IS NULL OR rv0.effective_to>now()) ORDER BY rv0.effective_from DESC LIMIT 1) ORDER BY ri.line_no) t),'[]') AS recipe_items
           FROM gcims.menus m
           LEFT JOIN gcims.menu_categories mc ON mc.company_id=m.company_id AND mc.id=m.category_id
           JOIN gcims.menu_variants mv ON mv.company_id=m.company_id AND mv.menu_id=m.id
           LEFT JOIN gcims.inventory_items retail_item ON retail_item.company_id=mv.company_id AND retail_item.id=mv.retail_inventory_item_id
           LEFT JOIN gcims.uoms retail_uom ON retail_uom.id=retail_item.base_uom_id
           LEFT JOIN gcims.outlet_menu_variants omv ON omv.company_id=mv.company_id AND omv.outlet_id=$2 AND omv.menu_variant_id=mv.id
           LEFT JOIN gcims.recipes r ON r.company_id=mv.company_id AND r.menu_variant_id=mv.id
          WHERE m.company_id=$1
          ORDER BY CASE WHEN EXISTS (SELECT 1 FROM gcims.recipe_versions rvx JOIN gcims.recipes rx ON rx.id = rvx.recipe_id WHERE rx.menu_variant_id = mv.id AND rvx.status = 'active' AND rvx.effective_from <= now() AND (rvx.effective_to IS NULL OR rvx.effective_to > now())) THEN 0 ELSE 1 END,
           mv.is_active DESC, m.is_active DESC, m.name, mv.is_default DESC, mv.name`, [companyId, outletId]
      ),
      db.query(
        `SELECT ii.id,ii.sku,ii.name,u.code AS uom_code
           FROM gcims.inventory_items ii JOIN gcims.uoms u ON u.id=ii.base_uom_id
          WHERE ii.company_id=$1 AND ii.is_active ORDER BY ii.name,ii.sku`, [companyId]
      ),
      db.query(
        `SELECT id,code,name FROM gcims.menu_categories WHERE company_id=$1 AND is_active ORDER BY sort_order,name`, [companyId]
      )
    ]);
    return { data: menuResult.rows.map((row) => ({ ...row, recipe_items: typeof row.recipe_items === 'string' ? JSON.parse(row.recipe_items) : (row.recipe_items ?? []) })), ingredients: ingredientResult.rows, categories: categoryResult.rows };
  });

  app.post('/admin/menus', { preHandler: [app.authenticate, app.requirePermission('admin.menu.update')] }, async (request, reply) => {
    const menu = MenuCreate.safeParse(request.body);
    const recipe = menu.success && menu.data.product_type === 'prepared' ? RecipeUpdate.safeParse(request.body) : null;
    if (!menu.success || (recipe && !recipe.success)) throw badRequest('Data produk atau resep tidak valid.', [...(menu.error?.issues ?? []), ...(recipe?.error?.issues ?? [])]);
    if (menu.data.product_type === 'retail' && !menu.data.retail_inventory_item_id) throw badRequest('Pilih SKU inventori untuk produk retail.');
    if (menu.data.product_type === 'prepared' && menu.data.retail_inventory_item_id) throw badRequest('Produk kafe tidak memakai mapping SKU retail.');
    const { companyId, outletId, userId } = request.gcims;
    const recipeItems = recipe?.data.items ?? [];
    const itemIds = [...new Set(recipeItems.map((item) => item.inventory_item_id))];
    if (itemIds.length !== recipeItems.length) throw badRequest('Bahan yang sama hanya boleh muncul satu kali dalam resep.');
    try {
      const created = await withTransaction(async (client) => {
        const category = await client.query(
          `SELECT id FROM gcims.menu_categories WHERE company_id=$1 AND id=$2 AND is_active FOR SHARE`,
          [companyId, menu.data.category_id]
        );
        if (!category.rowCount) throw badRequest('Kategori menu tidak aktif atau tidak ditemukan.');
        const inventoryIds = menu.data.product_type === 'retail' ? [menu.data.retail_inventory_item_id] : itemIds;
        const ingredients = await client.query(
          `SELECT id FROM gcims.inventory_items WHERE company_id=$1 AND is_active AND id=ANY($2::uuid[])`, [companyId, inventoryIds]
        );
        if (ingredients.rowCount !== inventoryIds.length) throw badRequest('Ada item inventori yang tidak aktif atau bukan milik company ini.');
        const insertedMenu = await client.query(
          `INSERT INTO gcims.menus(company_id,category_id,code,name,is_active)
           VALUES ($1,$2,$3,$4,TRUE) RETURNING id,code,name`,
          [companyId, menu.data.category_id, menu.data.code, menu.data.name]
        );
        const menuRow = insertedMenu.rows[0];
        const variant = await client.query(
          `INSERT INTO gcims.menu_variants(company_id,menu_id,code,name,price_amount,is_default,is_active,is_test_price,
             product_type,retail_inventory_item_id,retail_quantity_base)
           VALUES ($1,$2,'REGULAR','Reguler',$3,TRUE,TRUE,TRUE,$4,$5,$6) RETURNING id`,
          [companyId, menuRow.id, menu.data.price_amount, menu.data.product_type,
           menu.data.product_type === 'retail' ? menu.data.retail_inventory_item_id : null,
           menu.data.retail_quantity_base]
        );
        if (menu.data.product_type === 'retail') {
          await client.query(
            `INSERT INTO gcims.outlet_menu_variants(company_id,outlet_id,menu_variant_id,price_amount,is_available)
             VALUES ($1,$2,$3,$4,TRUE)`,
            [companyId,outletId,variant.rows[0].id,menu.data.price_amount]
          );
          await client.query(
            `INSERT INTO gcims.audit_logs(company_id,outlet_id,actor_user_id,action,entity_type,entity_id,after_data)
             VALUES ($1,$2,$3,'admin.retail_product.created','menu',$4,$5::jsonb)`,
            [companyId,outletId,userId,menuRow.id,JSON.stringify({ code:menuRow.code,name:menuRow.name,product_type:'retail',retail_inventory_item_id:menu.data.retail_inventory_item_id,retail_quantity_base:menu.data.retail_quantity_base,price_amount:menu.data.price_amount })]
          );
          return { ...menuRow, variant_id: variant.rows[0].id, product_type: 'retail' };
        }
        const recipeRow = await client.query(
          `INSERT INTO gcims.recipes(company_id,menu_variant_id,name)
           VALUES ($1,$2,$3) RETURNING id`,
          [companyId, variant.rows[0].id, `${menuRow.name} · Reguler`]
        );
        const version = await client.query(
          `INSERT INTO gcims.recipe_versions(company_id,recipe_id,version_no,status,effective_from,notes,created_by,approved_by)
           VALUES ($1,$2,1,'draft',now(),'Resep awal dari panel admin',$3,$3) RETURNING id`,
          [companyId, recipeRow.rows[0].id, userId]
        );
        for (const [index, item] of recipeItems.entries()) await client.query(
          `INSERT INTO gcims.recipe_items(company_id,recipe_version_id,line_no,inventory_item_id,quantity_base,preparation_note)
           VALUES ($1,$2,$3,$4,$5,$6)`,
          [companyId, version.rows[0].id, index + 1, item.inventory_item_id, item.quantity_base, item.preparation_note || null]
        );
        await client.query(`UPDATE gcims.recipe_versions SET status='active' WHERE id=$1`, [version.rows[0].id]);
        await client.query(
          `INSERT INTO gcims.audit_logs(company_id,outlet_id,actor_user_id,action,entity_type,entity_id,after_data)
           VALUES ($1,$2,$3,'admin.menu.created','menu',$4,$5::jsonb)`,
          [companyId, outletId, userId, menuRow.id, JSON.stringify({ code: menuRow.code, name: menuRow.name, product_type:'prepared', price_amount: menu.data.price_amount, recipe_items: recipeItems })]
        );
        return { ...menuRow, variant_id: variant.rows[0].id, recipe_version_id: version.rows[0].id };
      });
      return reply.code(201).send({ menu: created });
    } catch (error) {
      if (error.code === 'SQLITE_CONSTRAINT_UNIQUE' || error.code === '23505') throw conflict('MENU_CODE_EXISTS', 'Kode menu tersebut sudah digunakan.');
      throw error;
    }
  });

  app.delete('/admin/menus/:menuId', { preHandler: [app.authenticate, app.requirePermission('admin.menu.update')] }, async (request) => {
    if (!z.string().uuid().safeParse(request.params.menuId).success) throw notFound('Menu tidak ditemukan.');
    const { companyId, outletId, userId } = request.gcims;
    return withTransaction(async (client) => {
      const menu = await client.query(
        `SELECT id,code,name,is_active FROM gcims.menus WHERE company_id=$1 AND id=$2 FOR UPDATE`, [companyId, request.params.menuId]
      );
      if (!menu.rowCount) throw notFound('Menu tidak ditemukan.');
      const variants = await client.query(
        `SELECT id FROM gcims.menu_variants WHERE company_id=$1 AND menu_id=$2 FOR UPDATE`, [companyId, request.params.menuId]
      );
      const variantIds = variants.rows.map((row) => row.id);
      const referencedSale = variantIds.length ? await client.query(
        `SELECT 1 FROM gcims.sales_order_items soi
          LEFT JOIN gcims.recipe_versions rv ON rv.company_id=soi.company_id AND rv.id=soi.recipe_version_id
         WHERE soi.company_id=$1 AND (soi.menu_variant_id=ANY($2::uuid[]) OR rv.recipe_id IN (
           SELECT id FROM gcims.recipes WHERE company_id=$1 AND menu_variant_id=ANY($2::uuid[])
         )) LIMIT 1`, [companyId, variantIds]
      ) : { rowCount: 0 };
      const details = menu.rows[0];
      if (referencedSale.rowCount) {
        await client.query(`UPDATE gcims.menus SET is_active=FALSE,updated_at=now() WHERE company_id=$1 AND id=$2`, [companyId, details.id]);
        await client.query(`UPDATE gcims.menu_variants SET is_active=FALSE,updated_at=now() WHERE company_id=$1 AND menu_id=$2`, [companyId, details.id]);
        await client.query(`UPDATE gcims.outlet_menu_variants SET is_available=FALSE,updated_at=now() WHERE company_id=$1 AND menu_variant_id=ANY($2::uuid[])`, [companyId, variantIds]);
        await client.query(
          `INSERT INTO gcims.audit_logs(company_id,outlet_id,actor_user_id,action,entity_type,entity_id,before_data,after_data)
           VALUES ($1,$2,$3,'admin.menu.archived','menu',$4,$5::jsonb,jsonb_build_object('is_active',FALSE))`,
          [companyId, outletId, userId, details.id, JSON.stringify({ code: details.code, name: details.name, is_active: details.is_active })]
        );
        return { deleted: false, archived: true, code: details.code, name: details.name };
      }
      await client.query(
        `INSERT INTO gcims.audit_logs(company_id,outlet_id,actor_user_id,action,entity_type,entity_id,before_data)
         VALUES ($1,$2,$3,'admin.menu.deleted','menu',$4,$5::jsonb)`,
        [companyId, outletId, userId, details.id, JSON.stringify({ code: details.code, name: details.name })]
      );
      const recipes = await client.query(
        `SELECT id FROM gcims.recipes WHERE company_id=$1 AND menu_variant_id=ANY($2::uuid[])`, [companyId, variantIds]
      );
      const recipeIds = recipes.rows.map((row) => row.id);
      if (recipeIds.length) {
        await client.query(`UPDATE gcims.recipe_versions SET status='retired' WHERE company_id=$1 AND recipe_id=ANY($2::uuid[]) AND status='active'`, [companyId, recipeIds]);
        await client.query(`DELETE FROM gcims.recipe_items WHERE company_id=$1 AND recipe_version_id IN (SELECT id FROM gcims.recipe_versions WHERE company_id=$1 AND recipe_id=ANY($2::uuid[]))`, [companyId, recipeIds]);
        await client.query(`DELETE FROM gcims.recipe_versions WHERE company_id=$1 AND recipe_id=ANY($2::uuid[])`, [companyId, recipeIds]);
        await client.query(`DELETE FROM gcims.recipes WHERE company_id=$1 AND id=ANY($2::uuid[])`, [companyId, recipeIds]);
      }
      if (variantIds.length) {
        await client.query(`DELETE FROM gcims.outlet_menu_variants WHERE company_id=$1 AND menu_variant_id=ANY($2::uuid[])`, [companyId, variantIds]);
        await client.query(`DELETE FROM gcims.menu_variants WHERE company_id=$1 AND id=ANY($2::uuid[])`, [companyId, variantIds]);
      }
      await client.query(`DELETE FROM gcims.menus WHERE company_id=$1 AND id=$2`, [companyId, details.id]);
      return { deleted: true, archived: false, code: details.code, name: details.name };
    });
  });

  app.put('/admin/menus/:variantId/recipe', { preHandler: [app.authenticate, app.requirePermission('admin.menu.update')] }, async (request) => {
    if (!z.string().uuid().safeParse(request.params.variantId).success) throw notFound('Varian menu tidak ditemukan.');
    const parsed = RecipeUpdate.safeParse(request.body);
    if (!parsed.success) throw badRequest('Komposisi resep tidak valid.', parsed.error.issues);
    const { companyId, outletId, userId } = request.gcims;
    const uniqueIds = [...new Set(parsed.data.items.map((item) => item.inventory_item_id))];
    if (uniqueIds.length !== parsed.data.items.length) throw badRequest('Bahan yang sama hanya boleh muncul satu kali dalam resep.');
    return withTransaction(async (client) => {
      const variant = await client.query(
        `SELECT mv.id,mv.name,mv.product_type,m.name AS menu_name FROM gcims.menu_variants mv
          JOIN gcims.menus m ON m.company_id=mv.company_id AND m.id=mv.menu_id
         WHERE mv.company_id=$1 AND mv.id=$2 FOR UPDATE OF mv`, [companyId, request.params.variantId]
      );
      if (!variant.rowCount) throw notFound('Varian menu tidak ditemukan.');
      if (variant.rows[0].product_type === 'retail') throw badRequest('Produk retail memakai SKU stok langsung dan tidak memiliki resep BOM.');
      const ingredients = await client.query(
        `SELECT id FROM gcims.inventory_items WHERE company_id=$1 AND is_active AND id=ANY($2::uuid[])`, [companyId, uniqueIds]
      );
      if (ingredients.rowCount !== uniqueIds.length) throw badRequest('Ada bahan yang tidak aktif atau bukan milik outlet ini.');
      const recipeResult = await client.query(
        `INSERT INTO gcims.recipes (company_id,menu_variant_id,name)
         VALUES ($1,$2,$3) ON CONFLICT (menu_variant_id) DO UPDATE SET name=EXCLUDED.name RETURNING id`,
        [companyId, request.params.variantId, `${variant.rows[0].menu_name} · ${variant.rows[0].name}`]
      );
      const recipeId = recipeResult.rows[0].id;
      const active = await client.query(
        `SELECT id,version_no FROM gcims.recipe_versions WHERE company_id=$1 AND recipe_id=$2 AND status='active' FOR UPDATE`,
        [companyId, recipeId]
      );
      if (active.rowCount) await client.query(
        `UPDATE gcims.recipe_versions SET status='retired',effective_to=now() WHERE id=$1`, [active.rows[0].id]
      );
      const versionNo = active.rowCount
        ? Number(active.rows[0].version_no) + 1
        : Number((await client.query('SELECT COALESCE(MAX(version_no),0)+1 AS next FROM gcims.recipe_versions WHERE recipe_id=$1', [recipeId])).rows[0].next);
      const version = await client.query(
        `INSERT INTO gcims.recipe_versions (company_id,recipe_id,version_no,status,effective_from,notes,created_by,approved_by)
         VALUES ($1,$2,$3,'draft',now(),'Pembaruan melalui panel admin',$4,$4) RETURNING id`,
        [companyId, recipeId, versionNo, userId]
      );
      for (const [index, item] of parsed.data.items.entries()) await client.query(
        `INSERT INTO gcims.recipe_items (company_id,recipe_version_id,line_no,inventory_item_id,quantity_base,preparation_note)
         VALUES ($1,$2,$3,$4,$5,$6)`,
        [companyId, version.rows[0].id, index + 1, item.inventory_item_id, item.quantity_base, item.preparation_note || null]
      );
      await client.query(`UPDATE gcims.recipe_versions SET status='active' WHERE id=$1`, [version.rows[0].id]);
      await client.query(
        `INSERT INTO gcims.audit_logs (company_id,outlet_id,actor_user_id,action,entity_type,entity_id,before_data,after_data)
         VALUES ($1,$2,$3,'admin.menu.recipe_updated','recipe',$4,$5::jsonb,$6::jsonb)`,
        [companyId, outletId, userId, recipeId,
          JSON.stringify({ version_no: active.rowCount ? Number(active.rows[0].version_no) : null }),
          JSON.stringify({ version_no: versionNo, items: parsed.data.items })]
      );
      return { recipe_version_id: version.rows[0].id, version_no: versionNo };
    });
  });

}
