package main

import (
	"bytes"
	"cmp"
	"context"
	"encoding/json"
	"fmt"
	"math"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"time"

	"github.com/jamjallred/sf_car_database/internal/database"
	excelutils "github.com/jamjallred/sf_server_utils"
)

type makeModelCount struct {
	Make  string `json:"make"`
	Model string `json:"model"`
	Count int    `json:"count"`
}

type compareResult struct {
	Latest     *importJSON `json:"latest"`
	Duplicates int         `json:"duplicates"`
	NoVIN      int         `json:"noVin"`
	// The upload's VINs, so the page can ask for Missing again for other
	// batches (POST /api/nationwide/missing) without sending the file again.
	Vins []string `json:"vins"`
	missingJSON
	// Some uploaded cars are at an airport code that isn't in the map, so the
	// unsold car list leaves them off.
	UnknownCodes bool `json:"unknownCodes"`
}

// The cars of some batches that aren't in an upload.
type missingJSON struct {
	Batches []int64          `json:"batches"` // the batches compared with (see handlerBatches)
	Missing []carJSON        `json:"missing"` // their cars that aren't in the upload
	Pivot   []makeModelCount `json:"pivot"`   // Missing by make and model
}

// POST /api/nationwide/compare?batch=16&batch=15 — the Avis inventory export
// (.csv or .xlsx) in multipart field "file". Returns the cars of those
// batches (the latest sheet's by default) that aren't in it: the sold cars
// ("Show sold cars"). Only reads the database.
func (cfg *apiConfig) handlerNationwideCompare(w http.ResponseWriter, r *http.Request) {
	up, err := readCarList(w, r)
	if err != nil {
		respondErr(w, r, err, "could not read the spreadsheet")
		return
	}
	res, err := cfg.compareNationwide(r.Context(), up, r.URL.Query())
	if err != nil {
		respondErr(w, r, err, "could not compare the spreadsheet with the latest nationwide sheet")
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (cfg *apiConfig) compareNationwide(ctx context.Context, up priceCheckUpload, qs url.Values) (compareResult, error) {
	res := compareResult{Duplicates: up.Duplicates, NoVIN: up.NoVIN}
	if len(up.Rows) == 0 {
		return res, badRequest("no cars with a VIN were found in that file")
	}
	latest, err := cfg.latestImport(ctx)
	if err != nil {
		return res, err
	}
	if latest == nil {
		return res, badRequest("no nationwide sheet has been generated yet, so there's nothing to compare with")
	}
	res.Latest = latest

	vins := make([]string, len(up.Rows))
	for i, row := range up.Rows {
		vins[i] = row.VIN
	}
	res.Vins = vins
	if res.missingJSON, err = cfg.missingFrom(ctx, selectedBatches(qs, latest), vins, latest); err != nil {
		return res, err
	}

	unknown, err := cfg.dbQueries.UnknownCodeVins(ctx, vins)
	if err != nil {
		return res, err
	}
	res.UnknownCodes = len(unknown) > 0
	return res, nil
}

// POST /api/nationwide/unsold_sheet — the Avis inventory export (.csv or
// .xlsx) in multipart field "file". Downloads a nationwide sheet of the
// uploaded VINs ("Generate updated unsold car list"), laid out exactly like
// /api/create_sheet's, with each car's details from the database whichever
// import it came from. VINs that aren't in the database, or whose latest
// import had them at an unknown airport code, are left off. Only reads the
// database; the sheet isn't archived. X-Sheet-Summary says how many cars are
// on it.
func (cfg *apiConfig) handlerUnsoldSheet(w http.ResponseWriter, r *http.Request) {
	up, err := readCarList(w, r)
	if err != nil {
		respondErr(w, r, err, "could not read the spreadsheet")
		return
	}
	if len(up.Rows) == 0 {
		respondErr(w, r, badRequest("no cars with a VIN were found in that file"), "")
		return
	}
	rows, unknown, err := cfg.unsoldRows(r.Context(), up)
	if err != nil {
		respondErr(w, r, err, "could not build the unsold car list")
		return
	}
	if len(rows) == 0 {
		respondErr(w, r, badRequest("no VIN in the file can go on a sheet (none is in the database at a known airport code), so there's nothing to download"), "")
		return
	}
	wb, err := excelutils.BuildNationwide(rows)
	if err != nil {
		respondErr(w, r, err, "could not build the unsold car list")
		return
	}
	defer wb.Close()
	var buf bytes.Buffer
	if err := wb.Write(&buf); err != nil {
		respondErr(w, r, err, "could not build the unsold car list")
		return
	}
	summary := plural(len(rows), "car", "cars")
	if unknown > 0 {
		summary += fmt.Sprintf(" (%s at unknown airport codes left off)", plural(unknown, "car", "cars"))
	}
	w.Header().Set("X-Sheet-Summary", summary)
	sendXLSX(w, buf.Bytes(), cfg.nationwidePrefix+"unsold_"+time.Now().Format("2006-01-02")+".xlsx")
}

// unsoldRows returns a nationwide sheet row for each uploaded VIN that's in
// the database, in the upload's order, and how many were left off because
// their latest import had them at an unknown airport code (a car that moved
// there still has its old location in cars).
func (cfg *apiConfig) unsoldRows(ctx context.Context, up priceCheckUpload) ([][]string, int, error) {
	vins := make([]string, len(up.Rows))
	for i, row := range up.Rows {
		vins[i] = row.VIN
	}
	found, err := cfg.dbQueries.SearchCars(ctx, database.SearchCarsParams{Vins: vins, Lim: math.MaxInt32})
	if err != nil {
		return nil, 0, err
	}
	byVIN := make(map[string]database.Car, len(found))
	for _, c := range found {
		byVIN[c.Vin] = c
	}
	unknown, err := cfg.dbQueries.UnknownCodeVins(ctx, vins)
	if err != nil {
		return nil, 0, err
	}
	for _, v := range unknown {
		delete(byVIN, v)
	}
	var rows [][]string
	for _, row := range up.Rows {
		if c, ok := byVIN[row.VIN]; ok {
			rows = append(rows, nationwideRow(c))
		}
	}
	return rows, len(unknown), nil
}

// missingFrom returns the cars of the batches whose VIN isn't in vins.
func (cfg *apiConfig) missingFrom(ctx context.Context, batches []int64, vins []string, latest *importJSON) (missingJSON, error) {
	out := missingJSON{Batches: batches}
	cars, err := cfg.dbQueries.SearchCars(ctx, database.SearchCarsParams{ImportIds: batches, Lim: math.MaxInt32})
	if err != nil {
		return out, err
	}
	missing, pivot := missingCars(cars, vins)
	out.Pivot = pivot
	out.Missing = make([]carJSON, len(missing))
	for i, c := range missing {
		out.Missing[i] = toCarJSON(c, nil, nil, latest)
	}
	return out, nil
}

// POST /api/nationwide/missing — JSON {vins: [...], batch: [16, 15]} (the
// vins from an earlier /api/nationwide/compare; without batch, the latest
// sheet's) → {latest, batches, missing, pivot}: the cars of those batches
// that aren't among the VINs. Reads nothing but the database.
func (cfg *apiConfig) handlerNationwideMissing(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Vins  []string `json:"vins"`
		Batch []int64  `json:"batch"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4<<20)).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "expected JSON like {\"vins\": [\"…\"], \"batch\": [16]}")
		return
	}
	if len(req.Vins) > 50000 {
		writeError(w, http.StatusBadRequest, "too many VINs")
		return
	}
	ctx := r.Context()
	latest, err := cfg.latestImport(ctx)
	if err != nil {
		respondErr(w, r, err, "could not compare with the nationwide sheets")
		return
	}
	if latest == nil {
		writeError(w, http.StatusBadRequest, "no nationwide sheet has been generated yet, so there's nothing to compare with")
		return
	}
	batches := req.Batch
	if batches == nil {
		batches = []int64{latest.ID}
	}
	vins := make([]string, len(req.Vins))
	for i, v := range req.Vins {
		vins[i] = normalizeVIN(v)
	}
	res, err := cfg.missingFrom(ctx, batches, vins, latest)
	if err != nil {
		respondErr(w, r, err, "could not compare with the nationwide sheets")
		return
	}
	writeJSON(w, http.StatusOK, struct {
		Latest *importJSON `json:"latest"`
		missingJSON
	}{latest, res})
}

// missingCars returns the cars whose VIN isn't in vins, those of the most
// common make and model first, and the number of them of each make and model
// in the same order. Cars of one make and model keep the order given.
func missingCars(cars []database.Car, vins []string) ([]database.Car, []makeModelCount) {
	uploaded := make(map[string]bool, len(vins))
	for _, v := range vins {
		uploaded[v] = true
	}
	type key struct{ make, model string }
	counts := map[key]int{}
	var missing []database.Car
	for _, c := range cars {
		if !uploaded[normalizeVIN(c.Vin)] {
			missing = append(missing, c)
			counts[key{c.Make, c.Model}]++
		}
	}

	pivot := make([]makeModelCount, 0, len(counts))
	for k, n := range counts {
		pivot = append(pivot, makeModelCount{k.make, k.model, n})
	}
	slices.SortFunc(pivot, func(a, b makeModelCount) int {
		return cmp.Or(cmp.Compare(b.Count, a.Count), cmp.Compare(a.Make, b.Make), cmp.Compare(a.Model, b.Model))
	})
	rank := make(map[key]int, len(pivot))
	for i, p := range pivot {
		rank[key{p.Make, p.Model}] = i
	}
	slices.SortStableFunc(missing, func(a, b database.Car) int {
		return cmp.Compare(rank[key{a.Make, a.Model}], rank[key{b.Make, b.Model}])
	})
	return missing, pivot
}

// nationwideRow returns a saved car as a nationwide sheet row. An MSRP of
// "n/a" is stored as 0 (see saveNationwide), so 0 goes back to "n/a".
func nationwideRow(c database.Car) []string {
	price, msrp := "", "n/a"
	if c.Price != 0 {
		price = strconv.Itoa(int(c.Price))
	}
	if c.Msrp != 0 {
		msrp = strconv.Itoa(int(c.Msrp))
	}
	return []string{
		c.State, c.City, c.Year, c.Make, c.Model, c.Trim, c.Drive, c.Vin, c.Color,
		strconv.Itoa(int(c.Miles)), price, msrp,
	}
}
