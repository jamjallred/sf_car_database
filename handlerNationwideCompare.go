package main

import (
	"bytes"
	"cmp"
	"context"
	"math"
	"net/http"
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

type compareSheet struct {
	Name string `json:"name"`
	Rows int    `json:"rows"`
	Data []byte `json:"data"` // the .xlsx, base64 in JSON
}

type compareResult struct {
	Latest     *importJSON      `json:"latest"`
	Duplicates int              `json:"duplicates"`
	NoVIN      int              `json:"noVin"`
	Missing    []carJSON        `json:"missing"` // on the latest nationwide sheet, not in the upload
	Pivot      []makeModelCount `json:"pivot"`   // Missing by make and model
	// Some uploaded cars are at an airport code that isn't in the map, so
	// they were left off Sheet.
	UnknownCodes bool          `json:"unknownCodes"`
	Sheet        *compareSheet `json:"sheet"` // nil when no uploaded VIN can go on it
}

// POST /api/nationwide/compare — the Avis inventory export (.csv or .xlsx) in
// multipart field "file". Returns the latest nationwide sheet's cars that
// aren't in it, and a nationwide sheet of the uploaded VINs built from their
// details in the database. Uploaded VINs that aren't in the cars table,
// or are at an unknown airport code, are left off. Only reads the database;
// the sheet isn't archived.
func (cfg *apiConfig) handlerNationwideCompare(w http.ResponseWriter, r *http.Request) {
	up, err := readCarList(w, r)
	if err != nil {
		respondErr(w, r, err, "could not read the spreadsheet")
		return
	}
	res, err := cfg.compareNationwide(r.Context(), up)
	if err != nil {
		respondErr(w, r, err, "could not compare the spreadsheet with the latest nationwide sheet")
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (cfg *apiConfig) compareNationwide(ctx context.Context, up priceCheckUpload) (compareResult, error) {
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

	onSheet, err := cfg.dbQueries.SearchCars(ctx, database.SearchCarsParams{ImportIds: []int64{latest.ID}, Lim: math.MaxInt32})
	if err != nil {
		return res, err
	}
	vins := make([]string, len(up.Rows))
	for i, row := range up.Rows {
		vins[i] = row.VIN
	}
	missing, pivot := missingCars(onSheet, vins)
	res.Pivot = pivot
	res.Missing = make([]carJSON, len(missing))
	for i, c := range missing {
		res.Missing[i] = toCarJSON(c, nil, nil, latest)
	}

	found, err := cfg.dbQueries.SearchCars(ctx, database.SearchCarsParams{Vins: vins, Lim: math.MaxInt32})
	if err != nil {
		return res, err
	}
	byVIN := make(map[string]database.Car, len(found))
	for _, c := range found {
		byVIN[c.Vin] = c
	}
	// A car that has moved to an unknown code still has its details from an
	// earlier import in cars.
	unknown, err := cfg.dbQueries.UnknownCodeVins(ctx, vins)
	if err != nil {
		return res, err
	}
	res.UnknownCodes = len(unknown) > 0
	for _, v := range unknown {
		delete(byVIN, v)
	}
	var rows [][]string
	for _, row := range up.Rows {
		if c, ok := byVIN[row.VIN]; ok {
			rows = append(rows, nationwideRow(c))
		}
	}
	if len(rows) == 0 {
		return res, nil
	}

	wb, err := excelutils.BuildNationwide(rows)
	if err != nil {
		return res, err
	}
	defer wb.Close()
	var buf bytes.Buffer
	if err := wb.Write(&buf); err != nil {
		return res, err
	}
	res.Sheet = &compareSheet{
		Name: cfg.nationwidePrefix + "from_vins_" + time.Now().Format("2006-01-02") + ".xlsx",
		Rows: len(rows), Data: buf.Bytes(),
	}
	return res, nil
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
