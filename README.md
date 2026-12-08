# sf_car_database

Internal Go web app for building inventory spreadsheets and browsing the car database.

## Pages

| URL | What it does |
| --- | --- |
| `/app/` | Dashboard |
| `/app/generate_grounded` | Grounded CSV → grounded sheet (adds auction names) |
| `/app/nationwide` | In-service `.xlsx` export → nationwide sheet, saved to the database in the same step (see [Nationwide imports](#nationwide-imports)). Also compares an inventory export with the latest sheet (see [Nationwide compare](#nationwide-compare)) |
| `/app/generate_final_report` | Dibs sheet + results CSV → final report |
| `/app/inventory` | The cars of the nationwide sheets picked (see [Sheet batches](#sheet-batches)), filter by pasted VINs, call dibs, notes |
| `/app/price_check` | Daily export (.csv or .xlsx) → compare each VIN's price with its aviscarsales.com listing |
| `/app/fix_airport_codes` | Give a city and state to the airport codes of the cars in `unmapped_cars` (see [Fix airport codes](#fix-airport-codes)) |

## API

| Method | Path | Body / query |
| --- | --- | --- |
| `POST` | `/api/generate_grounded` | multipart `file` (.csv) |
| `POST` | `/api/create_sheet` | multipart `file` (.xlsx) or raw body → the nationwide sheet, also upserted into `cars`; `X-Sheet-Summary` header on the response, plus `X-Save-Error` if the database save failed |
| `POST` | `/api/nationwide/compare` | multipart `file` (.csv or .xlsx), `batch` in the URL as for `/api/cars` → `{latest, duplicates, noVin, vins, batches, missing, pivot, unknownCodes}` (Show sold cars) |
| `POST` | `/api/nationwide/unsold_sheet` | multipart `file` (.csv or .xlsx) → the unsold car list (.xlsx), `X-Sheet-Summary` header |
| `POST` | `/api/nationwide/missing` | JSON `{vins, batch}` (`vins` from the compare; without `batch`, the latest sheet's) → `{latest, batches, missing, pivot}` |
| `POST` | `/api/generate_final_report` | multipart `dibs` (.xlsx) + `initial` (.csv) |
| `POST` | `/api/saveToDB` | multipart `file` (nationwide .xlsx) or raw body → `{inserted, updated, skipped}` (re-saves an existing sheet; the page no longer uses it) |
| `POST` | `/api/updateAirportCodes` | — → `{codes}` |
| `GET` | `/api/airport_codes/unmapped` | — → `{codes: [{code, zone, district, rental, cars}]}`: the airport codes in `unmapped_cars` that aren't in the map, most cars first |
| `POST` | `/api/airport_codes` | JSON `{updatedBy, codes: [{code, city, state}]}` → `{added, updated}`, saved into `Airport_Codes.xlsx` |
| `GET` | `/api/cars` | `q`, `state` and `city` (each may repeat, any matches; a city is `ST\|City`), `vins` (split on commas, semicolons or whitespace), `batch` (batch IDs, repeated or comma separated; the latest sheet's by default, or `scope=all` for every car), `marked=1` (only cars with a dibs, a 2nd Wave tick or a non-blank note), `limit` (number or `all`), `offset` → cars with their `dibs` (oldest first), `notes` and `inLatest`, plus the `latest` import, the `batches` shown, and for pasted VINs `notFound` (not in the database) and `notSelected` (in batches not shown) |
| `GET` | `/api/batches` | — → `{batches: [{id, at, cars, latest}]}`, newest first |
| `POST` | `/api/notes` | JSON `{updatedBy, changes: [{vin, name, note}]}` (empty note deletes) → `{notes}` |
| `POST` | `/api/dibs` | JSON `{calledBy, changes: [{vin, name, claim}]}` (`name` is a dibs column or `2nd Wave`) → `{claimed, released, waveSet, waveCleared, dibs, wave}` |
| `GET` | `/api/dibs/all` | `batch` as for `/api/cars` → cars of those batches with an active dibs → `{cars, dibsNames, latest, batches}` (`/api/dibs/all.xlsx` takes the same) |
| `GET` | `/api/dibs/all.xlsx?tz=` | The same cars as a workbook (dibs as TRUE/FALSE; `tz`, e.g. `America/Chicago`, sets the filename's date) |
| `GET` | `/api/cars/states` | — |
| `GET` | `/api/cars/cities` | — → `{cities: [{state, city}]}` |
| `GET` | `/api/team` | — |
| `POST` | `/api/price_check/upload` | multipart `file` (.csv or .xlsx) → `{rows, priceColumn, duplicates}` |
| `GET` | `/api/avis/status` | — → download progress and snapshot age |
| `POST` | `/api/avis/refresh` | `?force=1` to re-download even if fresh |
| `POST` | `/api/avis/lookup` | JSON `{vins: [...]}` → `{fetchedAt, found}` |
| `GET` | `/healthz` | — |

Errors come back as `{"error": "message"}`, and the UI shows that message to the user.

## Running

```sh
cp .env.example .env   # then fill it in
go run .
```

`go.mod` replaces `sf_server_utils` with `../sf_server_utils`, so check out both repos side by side.

After editing anything in `sql/queries`, regenerate the database code with `sqlc generate`.

The front end is plain HTML/CSS/JS in `app/`, with no build step. Shared code lives in `app/css/app.css` and `app/js/common.js`.

## Nationwide imports

Each nationwide sheet generated is saved to the database as one import (`nationwide_imports`), in a single transaction:

- Every car on the sheet is upserted into `cars` by VIN, so new VINs are added, VINs already there take the new sheet's details, and cars not on this sheet stay as they were. Each car's `last_import_id` records the latest import it appeared in.
- Cars from the in-service export whose airport code isn't in the airport code map (and so aren't on the sheet) go to `unmapped_cars`, keyed by VIN, with their full in-service row: `raw` in the export's column order and `fields` by header name. A VIN seen again is updated, keeping its `first_seen`. There's no page for this table yet.

### Sheet batches

Each car belongs to the batch of the latest import it was on (`last_import_id`): the newest import's batch is every car on the latest sheet, and an older import's batch is its cars that weren't on any later sheet. An import that's nobody's latest (the same sheet saved again a few seconds later) has no batch and isn't offered. Only the latest import is known for each car, so a car can't be placed on the older sheets it was also on.

The Inventory page has a sheet menu (`SF.batchPicker` in `common.js`), and so does the Nationwide page's compare table, where changing it re-runs the comparison with the file's VINs without sending the file again. It starts on the latest sheet only; ticking older sheets adds their cars, shown in grey. At least one stays ticked, and **Latest only** goes back to the default. Everything on the page follows it: the table, searches, pasted VINs, View All Dibs, and the All Dibs pop-up and its export. The choice is kept per page in that browser (`batches.inventory`, `batches.nationwide`) for 24 hours after it was last changed, then goes back to the latest sheet; "latest" is kept as such, so a newer sheet takes its place. Reset filters also goes back to it, and an old link with `scope=all` ticks every sheet. Before the first import (an empty `nationwide_imports`), every car is shown.

The Price Check, Grounded and Final report pages don't use batches (Price Check always shows every car in the uploaded file), and neither does the nationwide sheet the Nationwide page's compare downloads: it has every uploaded VIN that's in the database.

Migration `004_imports.sql` treats the cars saved at the newest `timestamp` as the first import, so existing data keeps working.

## Nationwide compare

The second box on the Nationwide page takes the Avis inventory export (.csv or .xlsx with a VIN column and a price column, the same files the price check reads) and has two buttons. Neither saves anything to the database:

- **Show sold cars** fills the **Not in the uploaded file** table: it lists the cars of the sheets picked in its sheet menu (the latest by default; see [Sheet batches](#sheet-batches)) whose VIN isn't in the file, the most common make and model first. The **Pivot table** toggle shows the number of each make and model instead, and is remembered in that browser (`nationwide.missingPivot`). With the pivot showing, **Separate Years** adds a Year column and counts by year, make and model (remembered in `nationwide.separateYears`). **Export CSV** downloads the table as it's shown, including the pivot's total row.
- **Generate updated unsold car list** downloads a nationwide sheet of the file's VINs, laid out exactly like Generate and save's, as `<FILENAME_PREFIX_NATIONWIDE>unsold_YYYY-MM-DD.xlsx`. Every detail comes from `cars`, whichever import the car came from; the sheet menu doesn't affect it. It isn't archived in `ABSOLUTE_DIRECTORY`.
- VINs that aren't in the database are ignored. Cars whose most recent import had them at an unknown airport code (in `unmapped_cars`, and not imported normally since) are left off the unsold car list, even if `cars` has their details from an earlier import (the download's message says how many), and "Unknown airport codes present." shows in red above the sold cars table.

## Fix airport codes

The Fix Airport Codes page lists each airport code (`Chkin Loc Mnem`) of the cars in `unmapped_cars` that still isn't in the airport code map: one row per code, with the Rental Zone Desc, District Desc and Rental Desc of its most recently seen car and how many cars are at it. Type a City and State in the first two columns (the order the map keeps them in); Enter moves to the next empty City or State, in the same row first and then the rows below, and to Submit Changes when there are none left. Typed entries are kept for that browser tab until they're saved.

**Submit Changes** saves every filled-in row at once, or nothing if a row has only a city or only a state, or a state that isn't two letters. The codes are written into `Airport_Codes.xlsx` in the `sf_server_utils` assets folder (column B code, C city, D state; an existing code is updated, a new one is added below the last), after a copy of the workbook goes to `backups/` beside it. The cached map is then rebuilt, the saved codes drop off the page, and the server log records who saved what (the profile picked in the header). The cars themselves stay in `unmapped_cars` until the next nationwide sheet is generated, which puts them on it.

## Dibs

The inventory page has a checkbox column for each name in `dibsNames` (`handlerDibs.go`): Mike, Stan, Jaxon and Gregg. Ticked and unticked boxes stay in the browser until someone presses **Call Dibs**, which saves all the changes in one transaction. Active dibs live in `car_dibs` with the time they were called, and unticking a box deletes its row. Every claim and release is also written to `car_dibs_log`, along with the profile name of whoever pressed the button.

To tick many boxes at once, drag down a dibs column, Shift+click a second box, or Shift+click the column's heading to select every box shown, then press Space. Space unticks them instead if they're all ticked already, and Esc clears the selection. These are still unsaved changes until Call Dibs. Only the box itself changes a tick: clicking the rest of the cell selects that one box.

Clicking a person's dibs heading (Mike, Stan, Jaxon, Gregg) sorts the table: cars ticked for that person first, then cars without a 2nd Wave tick before those with one, then by that person's place in line on the car (1st, green, first). Clicking the 2nd Wave heading sorts 2nd Wave ticked cars first, then by who is 1st in line on the car: Mike, Stan, Jaxon, Gregg, then cars with no dibs. Click again to reverse the order. Unsaved ticks count as ticked when the sort is applied; the order doesn't change as you tick until you sort again.

**2nd Wave** is a checkbox column right after MSRP, on the main table and in the All Dibs pop-up and its export. It works like a dibs column: tick or untick boxes, select a run and press Space, and save with Call Dibs. It isn't pinned, has no order colours (a ticked cell is purple), and doesn't count as a dibs, so it doesn't put a car in the Export Dibs pop-up. Ticked cars are kept in `car_second_wave`, with who ticked them and when. Every tick and untick is logged in `car_dibs_log` with claimant `2nd Wave`. It can be hidden from the Columns menu like any other column.

For every kind of selection (dibs boxes, notes, car details), clicking anywhere other than a highlighted cell clears it. Clicking inside the selection keeps it, and dragging from there starts a new one. Shift+click extends it, and scrollbars and column resizing leave it alone. To edit a note inside a selected run, double-click it.

**View All Dibs**, just above Call Dibs, is a toggle filter: while it's on (green), the table shows only the cars of the sheets picked that have a saved dibs, a 2nd Wave tick or a non-blank note. It combines with the search, state, city and VIN filters, is remembered across refreshes, and is turned off by Reset filters. Cars that stop qualifying after a save stay in view until the table reloads.

**Export Dibs** (top right of the page) opens the All Dibs pop-up listing every car of the sheets picked that has at least one saved dibs. It shows all columns, including any hidden in the Columns menu: the car details, each person's dibs (a read-only tick, coloured by order) and their notes. **Export .xlsx** downloads the same list as `all_dibs_YYYY-MM-DD.xlsx`, with each dibs cell TRUE or FALSE and the claimed ones coloured. Unsaved ticks aren't included, and exports aren't archived in `ABSOLUTE_DIRECTORY`.

The pop-up's table works like the main one but is read-only. Click a heading to sort; a dibs heading sorts the same way as on the main table (saved ticks only). The 2nd Wave heading sorts the same way too. Shift+click a dibs or 2nd Wave heading, or click a notes heading, to select that column. Drag a column edge to resize it (double-click the edge to reset). The pop-up keeps its own widths (`inventory.allDibsColWidths`), starting from the main table's. Click, drag or Shift+click cells to select them; holding near an edge while dragging scrolls. Ctrl+C copies the selection, with dibs as TRUE/FALSE. A click outside the selection, or Esc, clears it; a second Esc closes the pop-up.

A car's dibs are coloured in the order they were called: 1st green, 2nd blue, 3rd yellow, 4th orange. Re-saving a box that's already ticked keeps its original time, and releasing a dibs moves the later ones up a place.

Each person also has a notes column. The notes sit in a panel that the **Notes** tab on the table's right edge slides out over the dibs columns, row for row, and tucks away again. Notes save on their own shortly after you leave the cell, into `car_notes` (one row per car per person, with who last changed it and when). Dragging the small square in the selected cell's corner down copies its text into the cells below, like Excel's fill handle. To clear many notes at once, drag down a notes column, Shift+click a second note, or click the column's label to select them, then press Delete or Backspace. That saves straight away, and an Undo link appears for a minute.

To copy car details, click a cell, drag across cells, or Shift+click to select a block, then press Ctrl+C (⌘C on a Mac). It pastes into a spreadsheet as rows and columns, leaving out hidden columns. Ctrl+C also copies a selected run of notes.

The **Columns** button lists every column; untick one to hide it. Hidden columns, column widths and whether the notes panel is out are remembered in that browser.

Apply the migrations with `goose -dir sql/schema postgres "$DB_URL" up`.

## Avis price check

The price check reads aviscarsales.com's inventory feed (`POST /api/widget/ws-inv-data/getInventory`), the same one its search pages use. Instead of one search per VIN, the server downloads the whole used inventory 48 cars at a time (about 62 requests for ~3,000 cars) with `AVIS_REQUEST_DELAY` between requests, so a full download takes roughly 3½ minutes at the default 3 seconds. The result is kept in memory for `AVIS_CACHE_TTL` (6 hours) and shared by everyone using the page; "Re-download Avis prices" forces a fresh copy.

Before each download the server re-reads robots.txt. It stops if the rules for `*` disallow the inventory page or the feed, and it uses the site's Crawl-delay if that is longer than ours. It retries a failed page twice, waiting at least 30 seconds (2 minutes after a 429 or 503), and gives up straight away on 401/403/404.

The AVIS Retail price is the listing's "TOTAL PRICE", which includes fees (the feed's `priceAfterFees`). A listing without a total uses its "Avis Price" plus "Total Fees". The sheet price comes from the first of these columns with a value: Sale Price, Buy It Now Price, Price, Asking Price, Internet Price, Opening Price.
