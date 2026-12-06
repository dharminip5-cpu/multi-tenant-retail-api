import { pathToFileURL } from 'node:url';
import { loadConfig } from '../config.js';
import { openDatabase } from './connection.js';
import { runMigrations } from './migrate.js';
import { forTenant } from './tenantDb.js';
import { findBranchByCode, registerBranchWithAdmin } from '../repositories/branchRepo.js';
import { createUser } from '../repositories/userRepo.js';
import { createCategory, createProduct } from '../repositories/catalogRepo.js';
import { createOrder } from '../repositories/orderRepo.js';

export function seedDatabase(db) {
  if (findBranchByCode(db, 'OAK-01')) {
    return { seeded: false, message: 'Database already seeded' };
  }

  // Branch 1: Oakwood Fresh Market
  const oak = registerBranchWithAdmin(db, {
    branch_code: 'OAK-01',
    branch_name: 'Oakwood Fresh Market',
    address: '12 Oakwood Avenue, North District',
    timezone: 'America/New_York',
    admin_name: 'Alice Oakwood',
    admin_email: 'admin@oakwood.retail',
    admin_password: 'Password123!',
  });

  const oakTdb = forTenant(db, oak.branch.id);
  const oakManager = createUser(oakTdb, oak.user.id, {
    email: 'inventory@oakwood.retail',
    full_name: 'Liam Inventory',
    role: 'inventory_manager',
    password: 'Password123!',
  });
  const oakCashier = createUser(oakTdb, oak.user.id, {
    email: 'cashier@oakwood.retail',
    full_name: 'Maya Cashier',
    role: 'cashier',
    password: 'Password123!',
  });

  const oakProduce = createCategory(oakTdb, oakManager.id, {
    name: 'Fresh Produce',
    slug: 'fresh-produce',
    description: 'Locally sourced fruits and vegetables',
  });
  const oakDairy = createCategory(oakTdb, oakManager.id, {
    name: 'Dairy & Eggs',
    slug: 'dairy-eggs',
    description: 'Chilled milk, cheese, and farm eggs',
  });

  const oakMilk = createProduct(oakTdb, oakManager.id, {
    category_id: oakDairy.id,
    sku: 'OAK-MILK-1L',
    barcode: '8901000100011',
    name: 'Oakwood Organic Whole Milk 1L',
    unit: 'litre',
    price_cents: 399,
    cost_cents: 240,
    stock_qty: 80,
    reorder_level: 15,
  });
  const oakApples = createProduct(oakTdb, oakManager.id, {
    category_id: oakProduce.id,
    sku: 'OAK-APPL-1KG',
    barcode: '8901000100028',
    name: 'Honeycrisp Apples 1kg',
    unit: 'kg',
    price_cents: 549,
    cost_cents: 320,
    stock_qty: 45,
    reorder_level: 10,
  });

  createOrder(
    oakTdb,
    oakCashier.id,
    {
      payment_method: 'card',
      items: [
        { product_id: oakMilk.id, quantity: 2 },
        { product_id: oakApples.id, quantity: 1 },
      ],
    },
    { idempotencyKey: 'seed-oak-order-1', taxBps: 500 }
  );

  // Branch 2: Riverside Neighbourhood Mart
  const riv = registerBranchWithAdmin(db, {
    branch_code: 'RIV-02',
    branch_name: 'Riverside Neighbourhood Mart',
    address: '88 Riverfront Road, East Quarter',
    timezone: 'America/New_York',
    admin_name: 'Bob Riverside',
    admin_email: 'admin@riverside.retail',
    admin_password: 'Password123!',
  });

  const rivTdb = forTenant(db, riv.branch.id);
  const rivBakery = createCategory(rivTdb, riv.user.id, {
    name: 'Artisan Bakery',
    slug: 'artisan-bakery',
    description: 'Daily baked sourdough and pastries',
  });
  createProduct(rivTdb, riv.user.id, {
    category_id: rivBakery.id,
    sku: 'RIV-BREAD-01',
    barcode: '8902000200019',
    name: 'Country Sourdough Loaf',
    unit: 'each',
    price_cents: 650,
    cost_cents: 310,
    stock_qty: 30,
    reorder_level: 8,
  });

  return {
    seeded: true,
    branches: [oak.branch.code, riv.branch.code],
  };
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const config = loadConfig();
  const db = openDatabase(config.dbPath);
  runMigrations(db, config.migrationsDir);
  const result = seedDatabase(db);
  console.log(JSON.stringify(result, null, 2));
  db.close();
}
