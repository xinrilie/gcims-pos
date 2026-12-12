import { registerAdminMenus } from './admin-menus.js';
import { registerAdminUsers } from './admin-users.js';
import { registerAdminExpenses } from './admin-expenses.js';
import { registerAdminReports } from './admin-reports.js';
import { registerAdminInventory } from './admin-inventory.js';

export async function adminRoutes(app) {
  await registerAdminMenus(app);
  await registerAdminUsers(app);
  await registerAdminExpenses(app);
  await registerAdminReports(app);
  await registerAdminInventory(app);
}
