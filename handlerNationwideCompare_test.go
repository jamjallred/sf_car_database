package main

import (
	"slices"
	"testing"

	"github.com/jamjallred/sf_car_database/internal/database"
)

func TestMissingCars(t *testing.T) {
	car := func(vin, mk, model string) database.Car { return database.Car{Vin: vin, Make: mk, Model: model} }
	cars := []database.Car{
		car("A", "KIA", "SOUL"), car("B", "FORD", "BRONCO"), car("C", "MAZDA", "CX-5"),
		car("D", "FORD", "BRONCO"), car("E", "KIA", "SOUL"), car("F", "KIA", "SOUL"), car("G", "AUDI", "A4"),
	}
	missing, pivot := missingCars(cars, []string{"E", "F", "Z"})

	var got []string
	for _, c := range missing {
		got = append(got, c.Vin)
	}
	// BRONCO ×2 first, then the single cars by make.
	if want := []string{"B", "D", "G", "A", "C"}; !slices.Equal(got, want) {
		t.Fatalf("missing = %v, want %v", got, want)
	}
	wantPivot := []makeModelCount{{"FORD", "BRONCO", 2}, {"AUDI", "A4", 1}, {"KIA", "SOUL", 1}, {"MAZDA", "CX-5", 1}}
	if !slices.Equal(pivot, wantPivot) {
		t.Fatalf("pivot = %v, want %v", pivot, wantPivot)
	}
}

func TestNationwideRow(t *testing.T) {
	c := database.Car{State: "OK", City: "Tulsa", Year: "2026", Vin: "V", Miles: 10, Price: 20, Msrp: 0}
	row := nationwideRow(c)
	if len(row) != colMSRP+1 || row[colVIN] != "V" || row[colMiles] != "10" || row[colPrice] != "20" || row[colMSRP] != "n/a" {
		t.Fatalf("row = %q", row)
	}
	c.Msrp = 30
	if row := nationwideRow(c); row[colMSRP] != "30" {
		t.Fatalf("MSRP = %q", row[colMSRP])
	}
}
