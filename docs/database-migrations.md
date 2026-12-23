# Database Migrations

The database is **disposable**: `data.db` is gitignored and holds nothing but seed data, rebuilt from `drizzle/` and `scripts/seed.ts` on every seed. Every schema change is therefore free, and `scripts/seed.ts` is part of the change rather than a follow-up: a stale seed fails, or produces data that no longer matches the schema.

## Steps

1. **Edit the schema** in `app/db/schema.ts`.

2. **Generate the migration** with `npm run db:generate`. Read the new SQL file in `drizzle/` and confirm it says what you intended.

3. **Update `scripts/seed.ts`** for every table you touched:
   - **New table**: add a `DROP TABLE IF EXISTS` line to the drop block at the top of `seed()`, positioned above the tables it has foreign keys into (children drop first), and insert rows for it.
   - **New non-nullable column**: give it a value in every `.values({ ... })` call for that table.
   - **Renamed or removed column**: rename or remove it at every insert site for that table.
   - **New enum**: import it from `../app/db/schema` and use its members at the insert sites, matching how `UserRole` and `CourseStatus` are used.

4. **Reseed** with `npm run db:seed`.

5. **Typecheck** with `npm run typecheck`.

Done when every table changed in step 1 is accounted for in step 3, `npm run db:seed` prints its summary of row counts, and the typecheck passes.

## When the seed fails to start

A half-applied migration can leave `data.db` in a state the seed cannot drop its way out of. Delete it and reseed:

```bash
rm -f data.db data.db-shm data.db-wal
npm run db:seed
```

## Migrating without reseeding

The seed applies migrations itself, so reach for `npm run db:migrate` only to watch a migration land on existing rows.
