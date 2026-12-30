/**
 * Row number to label: 0 is A, 25 is Z, 26 is AA.
 * @param {number} index
 * @returns {string}
 */
export function rowLabel(index) {
  let label = '';
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) {
    label = String.fromCharCode(65 + ((n - 1) % 26)) + label;
  }
  return label;
}

/**
 * Turns sections into individual seats on a grid. Sections are stacked from the
 * stage backwards with an empty row between them, and rows are centred.
 * Used by the API to create seats and by the web form to preview them.
 * @param {{ name: string, tier: string, rows: number, seatsPerRow: number }[]} sections
 * @returns {{ section: string, tier: string, rowLabel: string, seatNumber: number, x: number, y: number }[]}
 */
export function layoutSeats(sections) {
  const widest = Math.max(0, ...sections.map((s) => s.seatsPerRow));
  const seats = [];
  let y = 0;
  for (const s of sections) {
    const indent = Math.floor((widest - s.seatsPerRow) / 2);
    for (let row = 0; row < s.rows; row += 1, y += 1) {
      for (let n = 0; n < s.seatsPerRow; n += 1) {
        seats.push({
          section: s.name,
          tier: s.tier,
          rowLabel: rowLabel(row),
          seatNumber: n + 1,
          x: indent + n,
          y,
        });
      }
    }
    y += 1;
  }
  return seats;
}
