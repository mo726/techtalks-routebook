/**
 * RouteBook development seed.
 *
 * Creates synthetic data only (TDD section 8.3 "Primary MVP Acceptance Test"):
 *   - one SUPERVISOR and one DRIVER (Supabase Auth user + staff profile)
 *   - one customer, Cedar Market, with a zero opening balance
 *   - one product, Bottle, priced at 100 cents
 *   - one van day for the driver, left in PREPARING state
 *
 * Optional: pass --open-day to also assign Cedar Market as visit 1, load 100
 * bottles and open the day, so the driver pages have data straight away.
 *
 * The script is additive and safe to re-run: it never deletes or overwrites
 * business records and reuses anything that already exists.
 *
 * Run it with `npm run seed` (or `npm run seed -- --open-day`).
 *
 * Environment (read from the shell, or from .env.local by `npm run seed`):
 *   MIGRATION_DATABASE_URL     Elevated connection. The runtime DATABASE_URL
 *                              role cannot insert staff profiles.
 *   NEXT_PUBLIC_SUPABASE_URL   Supabase project URL.
 *   SUPABASE_SERVICE_ROLE_KEY  Used only here, to create the Auth users.
 *                              Never use it in the application runtime.
 *   SEED_STAFF_PASSWORD        Required. Private password for newly created
 *                              demo accounts. The script never prints it.
 *   E2E_DEMO_PROJECT_REF       Required Supabase project ref for safety checks.
 *   E2E_DEMO_CONFIRM           Required explicit disposable-demo confirmation.
 *   SEED_SUPERVISOR_EMAIL / SEED_DRIVER_EMAIL / SEED_VAN_CODE   Optional.
 */
import { createClient } from "@supabase/supabase-js";
import { Client } from "pg";

type StaffRole = "DRIVER" | "SUPERVISOR";

type StaffSeed = {
  email: string;
  displayName: string;
  role: StaffRole;
};

type SeededStaff = StaffSeed & {
  id: string;
  /** Set only when the Auth user was created by this run. */
  password: string | null;
};

const SEED = {
  supervisor: {
    email: process.env.SEED_SUPERVISOR_EMAIL ?? "seed.supervisor@example.com",
    displayName: "Rana Aoun",
    role: "SUPERVISOR",
  },
  driver: {
    email: process.env.SEED_DRIVER_EMAIL ?? "seed.driver@example.com",
    displayName: "Samir Haddad",
    role: "DRIVER",
  },
  customer: { name: "Cedar Market", location: "Hamra Street, Beirut" },
  product: { name: "Bottle", unit: "bottle", priceCents: 100 },
  van: { code: (process.env.SEED_VAN_CODE ?? "VAN-01").trim().toUpperCase() },
  openingQuantity: 100,
} as const satisfies {
  supervisor: StaffSeed;
  driver: StaffSeed;
  customer: { name: string; location: string };
  product: { name: string; unit: string; priceCents: number };
  van: { code: string };
  openingQuantity: number;
};

function requireEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(`${name} is required. See the "Seeding" section of the README.`);
  }
  return value;
}

/** The business date is defined in Asia/Beirut (TDD section 4.1.4). */
function beirutBusinessDate(now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Beirut",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

function log(message: string): void {
  console.log(message);
}

/* ------------------------------------------------------------------ */
/* Supabase Auth                                                       */
/* ------------------------------------------------------------------ */

type AuthAdmin = ReturnType<typeof createClient>["auth"]["admin"];

async function findAuthUserId(
  admin: AuthAdmin,
  email: string,
): Promise<string | null> {
  const wanted = email.toLowerCase();
  const perPage = 200;
  for (let page = 1; ; page += 1) {
    const { data, error } = await admin.listUsers({ page, perPage });
    if (error) {
      throw new Error(`Could not list Auth users: ${error.message}`);
    }
    const match = data.users.find((user) => user.email?.toLowerCase() === wanted);
    if (match) {
      return match.id;
    }
    if (data.users.length < perPage) {
      return null;
    }
  }
}

async function ensureAuthUser(
  admin: AuthAdmin,
  staff: StaffSeed,
  password: string,
): Promise<SeededStaff> {
  const existingId = await findAuthUserId(admin, staff.email);
  if (existingId) {
    log(`  Auth user exists:  ${staff.email}`);
    return { ...staff, id: existingId, password: null };
  }

  const { data, error } = await admin.createUser({
    email: staff.email,
    password,
    email_confirm: true,
  });
  if (error || !data.user) {
    throw new Error(
      `Could not create Auth user ${staff.email}: ${error?.message ?? "no user returned"}`,
    );
  }
  log(`  Auth user created: ${staff.email}`);
  return { ...staff, id: data.user.id, password };
}

/* ------------------------------------------------------------------ */
/* Database                                                            */
/* ------------------------------------------------------------------ */

async function upsertStaffProfile(db: Client, staff: SeededStaff): Promise<void> {
  await db.query(
    `INSERT INTO routebook.staff_profiles (id, display_name, role, active)
     VALUES ($1, $2, $3, true)
     ON CONFLICT (id) DO UPDATE
       SET display_name = EXCLUDED.display_name,
           role = EXCLUDED.role,
           active = true`,
    [staff.id, staff.displayName, staff.role],
  );
  log(`  Staff profile:     ${staff.displayName} (${staff.role})`);
}

async function ensureCustomer(db: Client): Promise<string> {
  const { name, location } = SEED.customer;
  const existing = await db.query<{
    id: string;
    opening_balance_cents: string;
    active: boolean;
  }>(
    `SELECT id, opening_balance_cents, active
       FROM routebook.customers
      WHERE name = $1 AND location = $2
      ORDER BY created_at, id
      LIMIT 1`,
    [name, location],
  );
  const row = existing.rows[0];
  if (row) {
    log(`  Customer exists:   ${name}`);
    if (row.opening_balance_cents !== "0" || !row.active) {
      log(
        `  ! ${name} already has an opening balance or is archived, so it is not a clean baseline.`,
      );
    }
    return row.id;
  }

  const created = await db.query<{ id: string }>(
    `INSERT INTO routebook.customers (name, location)
     VALUES ($1, $2)
     RETURNING id`,
    [name, location],
  );
  log(`  Customer created:  ${name} (opening balance 0)`);
  return created.rows[0].id;
}

async function ensureProduct(db: Client): Promise<string> {
  const { name, unit, priceCents } = SEED.product;
  const existing = await db.query<{
    id: string;
    price_cents: string;
    active: boolean;
  }>(
    `SELECT id, price_cents, active
       FROM routebook.products
      WHERE name = $1 AND unit = $2
      ORDER BY created_at, id
      LIMIT 1`,
    [name, unit],
  );
  const row = existing.rows[0];
  if (row) {
    log(`  Product exists:    ${name}`);
    if (row.price_cents !== String(priceCents) || !row.active) {
      log(
        `  ! ${name} exists with a different price or is archived. It was left unchanged.`,
      );
    }
    return row.id;
  }

  const created = await db.query<{ id: string }>(
    `INSERT INTO routebook.products (name, unit, price_cents)
     VALUES ($1, $2, $3)
     RETURNING id`,
    [name, unit, priceCents],
  );
  log(`  Product created:   ${name} at ${priceCents} cents`);
  return created.rows[0].id;
}

type VanDayRow = {
  id: string;
  van_code: string;
  business_date: string;
  driver_id: string;
  state: "PREPARING" | "OPEN" | "CLOSED";
};

const VAN_DAY_COLUMNS = `id, van_code, to_char(business_date, 'YYYY-MM-DD') AS business_date, driver_id, state`;

async function ensureVanDay(
  db: Client,
  driverId: string,
  supervisorId: string,
): Promise<VanDayRow> {
  const businessDate = beirutBusinessDate();
  const { code } = SEED.van;

  const sameDay = await db.query<VanDayRow>(
    `SELECT ${VAN_DAY_COLUMNS}
       FROM routebook.van_days
      WHERE van_code = $1 AND business_date = $2`,
    [code, businessDate],
  );
  if (sameDay.rows[0]) {
    const day = sameDay.rows[0];
    if (day.driver_id !== driverId) {
      throw new Error(
        `${code} on ${businessDate} already belongs to a different driver. Set SEED_VAN_CODE to another code.`,
      );
    }
    log(`  Van day exists:    ${code} on ${businessDate} (${day.state})`);
    if (day.state === "CLOSED") {
      log(
        "  ! That day is closed. Set SEED_VAN_CODE (for example VAN-02) to start a fresh one.",
      );
    }
    return day;
  }

  // A van and a driver can each have only one PREPARING/OPEN day at a time.
  const active = await db.query<VanDayRow>(
    `SELECT ${VAN_DAY_COLUMNS}
       FROM routebook.van_days
      WHERE state IN ('PREPARING', 'OPEN')
        AND (van_code = $1 OR driver_id = $2)`,
    [code, driverId],
  );
  const reusable = active.rows.find(
    (day) => day.van_code === code && day.driver_id === driverId,
  );
  if (reusable && active.rows.length === 1) {
    log(
      `  Van day exists:    ${code} on ${reusable.business_date} (${reusable.state}), reused`,
    );
    return reusable;
  }
  if (active.rows.length > 0) {
    const detail = active.rows
      .map((day) => `${day.van_code} on ${day.business_date} (${day.state})`)
      .join(", ");
    throw new Error(
      `Cannot create a new van day because an active one conflicts: ${detail}. ` +
        "Close it first, or set SEED_VAN_CODE to use a different van.",
    );
  }

  const created = await db.query<VanDayRow>(
    `INSERT INTO routebook.van_days (van_code, business_date, driver_id, created_by)
     VALUES ($1, $2, $3, $4)
     RETURNING ${VAN_DAY_COLUMNS}`,
    [code, businessDate, driverId, supervisorId],
  );
  log(`  Van day created:   ${code} on ${businessDate} (PREPARING)`);
  return created.rows[0];
}

async function openVanDay(
  db: Client,
  day: VanDayRow,
  customerId: string,
  productId: string,
): Promise<void> {
  if (day.state !== "PREPARING") {
    log(`  Van day is already ${day.state}, so the load, visit and open step was skipped.`);
    return;
  }

  await db.query(
    `INSERT INTO routebook.visits (day_id, customer_id, position)
     SELECT $1::uuid, $2::uuid,
            COALESCE((SELECT MAX(position) FROM routebook.visits WHERE day_id = $1::uuid), 0) + 1
      WHERE NOT EXISTS (
        SELECT 1 FROM routebook.visits
         WHERE day_id = $1::uuid AND customer_id = $2::uuid
      )`,
    [day.id, customerId],
  );
  await db.query(
    `INSERT INTO routebook.load_items (day_id, product_id, opening_qty)
     VALUES ($1, $2, $3)
     ON CONFLICT (day_id, product_id) DO NOTHING`,
    [day.id, productId, SEED.openingQuantity],
  );
  await db.query(
    `UPDATE routebook.van_days
        SET state = 'OPEN', revision = revision + 1
      WHERE id = $1 AND state = 'PREPARING'`,
    [day.id],
  );
  log(
    `  Van day opened:    visit 1 is ${SEED.customer.name}, ${SEED.openingQuantity} ${SEED.product.name} loaded`,
  );
}

/* ------------------------------------------------------------------ */
/* Main                                                                */
/* ------------------------------------------------------------------ */

async function main(): Promise<void> {
  if (process.env.NODE_ENV === "production") {
    throw new Error("Refusing to seed demo data when NODE_ENV is production.");
  }

  const openDay = process.argv.includes("--open-day");
  const databaseUrl = requireEnv("MIGRATION_DATABASE_URL");
  const supabaseUrl = requireEnv("NEXT_PUBLIC_SUPABASE_URL");
  const serviceRoleKey = requireEnv("SUPABASE_SERVICE_ROLE_KEY");
  const projectRef = requireEnv("E2E_DEMO_PROJECT_REF");
  const confirmation = requireEnv("E2E_DEMO_CONFIRM");
  const staffPassword = requireEnv("SEED_STAFF_PASSWORD");

  if (confirmation !== "YES-I-UNDERSTAND-DEMO") {
    throw new Error("Set E2E_DEMO_CONFIRM=YES-I-UNDERSTAND-DEMO only for a disposable DEMO project.");
  }
  if (!/^[a-z0-9]{6,24}$/.test(projectRef)) {
    throw new Error("E2E_DEMO_PROJECT_REF must be the project's Supabase project ref.");
  }

  const apiUrl = new URL(supabaseUrl);
  if (apiUrl.hostname !== `${projectRef}.supabase.co`) {
    throw new Error("E2E_DEMO_PROJECT_REF does not match NEXT_PUBLIC_SUPABASE_URL.");
  }

  const dbUrl = new URL(databaseUrl);
  const directDatabaseHost = `db.${projectRef}.supabase.co`;
  const poolerForProject =
    dbUrl.hostname.endsWith(".pooler.supabase.com") &&
    decodeURIComponent(dbUrl.username).endsWith(`.${projectRef}`);
  if (dbUrl.hostname !== directDatabaseHost && !poolerForProject) {
    throw new Error("MIGRATION_DATABASE_URL must target the database for E2E_DEMO_PROJECT_REF.");
  }

  log(`Seeding RouteBook synthetic data into verified demo project ${projectRef}.`);

  // Auth calls happen before the database transaction: TDD section 4.3 forbids
  // network calls to Auth inside a database transaction.
  log("\nAuth users");
  const supabase = createClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const supervisor = await ensureAuthUser(supabase.auth.admin, SEED.supervisor, staffPassword);
  const driver = await ensureAuthUser(supabase.auth.admin, SEED.driver, staffPassword);

  const db = new Client({ connectionString: databaseUrl });
  await db.connect();
  try {
    await db.query("BEGIN");
    log("\nDatabase");
    await upsertStaffProfile(db, supervisor);
    await upsertStaffProfile(db, driver);
    const customerId = await ensureCustomer(db);
    const productId = await ensureProduct(db);
    const day = await ensureVanDay(db, driver.id, supervisor.id);
    if (openDay) {
      await openVanDay(db, day, customerId, productId);
    }
    await db.query("COMMIT");
  } catch (error) {
    await db.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    await db.end();
  }

  log("\nDone. Sign in at /login with:");
  for (const staff of [supervisor, driver]) {
    log(
      `  ${staff.role.padEnd(10)} ${staff.email}  ${
        staff.password ? "(use private SEED_STAFF_PASSWORD)" : "(existing account, password unchanged)"
      }`,
    );
  }
}

main().catch((error: unknown) => {
  console.error(`\nSeed failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
