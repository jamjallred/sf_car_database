-- name: CreateImport :one
INSERT INTO nationwide_imports (created_at) VALUES ($1) RETURNING id;

-- name: FinishImport :exec
UPDATE nationwide_imports SET cars = $2, unmapped = $3 WHERE id = $1;

-- name: LatestImport :one
SELECT id, created_at, cars FROM nationwide_imports ORDER BY id DESC LIMIT 1;

-- name: UpsertUnmappedCar :exec
-- A VIN seen again takes the newest row; first_seen is kept.
INSERT INTO unmapped_cars (vin, airport_code, fields, raw, import_id, first_seen, last_seen)
VALUES ($1, $2, $3, $4, $5, $6, $6)
ON CONFLICT (vin) DO UPDATE SET
    airport_code = EXCLUDED.airport_code,
    fields = EXCLUDED.fields,
    raw = EXCLUDED.raw,
    import_id = EXCLUDED.import_id,
    last_seen = EXCLUDED.last_seen;

-- name: UnknownCodeVins :many
-- The given VINs whose most recent import had them at an airport code that
-- isn't in the map. A car imported normally since then isn't included.
SELECT u.vin FROM unmapped_cars u
LEFT JOIN cars c ON c.vin = u.vin
WHERE u.vin = ANY(sqlc.arg('vins')::text[])
  AND (c.last_import_id IS NULL OR c.last_import_id < u.import_id);

-- name: ListBatches :many
-- Each car belongs to the batch of the latest nationwide import it was on.
-- Imports that are nobody's latest (a sheet saved again) have no batch.
SELECT i.id, i.created_at, count(c.vin)::int AS cars
FROM nationwide_imports i
JOIN cars c ON c.last_import_id = i.id
GROUP BY i.id
ORDER BY i.id DESC;

-- name: VinBatches :many
-- The batch (latest import) of each given VIN that's in the cars table.
SELECT vin, last_import_id FROM cars WHERE vin = ANY(sqlc.arg('vins')::text[]);

-- name: ListUnmappedCodes :many
-- One row per airport code in unmapped_cars, with the descriptions from its
-- most recently seen car and how many cars are at it.
SELECT airport_code,
       coalesce((array_agg(fields->>'Rental Zone Desc' ORDER BY last_seen DESC))[1], '')::text AS zone,
       coalesce((array_agg(fields->>'District Desc' ORDER BY last_seen DESC))[1], '')::text AS district,
       coalesce((array_agg(fields->>'Rental Desc' ORDER BY last_seen DESC))[1], '')::text AS rental,
       count(*)::int AS cars
FROM unmapped_cars
GROUP BY airport_code
ORDER BY cars DESC, airport_code;
