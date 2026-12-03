package main

import (
	"net/url"
	"slices"
	"testing"
)

func TestSplitVINs(t *testing.T) {
	got := splitVINs("1abc, 2DEF\n3ghi\t\"4JKL\";  2def\r\n\n")
	want := []string{"1ABC", "2DEF", "3GHI", "4JKL"}
	if !slices.Equal(got, want) {
		t.Fatalf("splitVINs = %v, want %v", got, want)
	}
	if got := splitVINs("  \n, "); got != nil {
		t.Fatalf("splitVINs(blank) = %v, want nil", got)
	}
}

func TestCleanList(t *testing.T) {
	got := cleanList([]string{" OK", "", "TX", "OK", "  "})
	if len(got) != 2 || got[0] != "OK" || got[1] != "TX" {
		t.Fatalf("cleanList = %q", got)
	}
	if cleanList(nil) != nil || cleanList([]string{" "}) != nil {
		t.Fatal("blank lists should be nil")
	}
}

func TestSelectedBatches(t *testing.T) {
	latest := &importJSON{ID: 15}
	q := func(s string) url.Values { v, _ := url.ParseQuery(s); return v }
	cases := []struct {
		query  string
		latest *importJSON
		want   []int64
	}{
		{"", latest, []int64{15}},
		{"q=ford", latest, []int64{15}},
		{"scope=all", latest, nil},
		{"batch=15&batch=11", latest, []int64{15, 11}},
		{"batch=15,7&scope=all", latest, []int64{15, 7}},
		{"batch=x", latest, []int64{}},
		{"batch=11", nil, nil}, // before the first import every car counts
	}
	for _, c := range cases {
		got := selectedBatches(q(c.query), c.latest)
		if !slices.Equal(got, c.want) || (got == nil) != (c.want == nil) {
			t.Errorf("selectedBatches(%q) = %#v, want %#v", c.query, got, c.want)
		}
	}
}

func TestInBatches(t *testing.T) {
	eleven := int64(11)
	if !inBatches(nil, nil) || !inBatches(&eleven, nil) {
		t.Fatal("nil ids should include every car")
	}
	if inBatches(nil, []int64{11}) || !inBatches(&eleven, []int64{15, 11}) || inBatches(&eleven, []int64{15}) || inBatches(&eleven, []int64{}) {
		t.Fatal("wrong membership")
	}
}
