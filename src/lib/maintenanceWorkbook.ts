import { read, utils } from 'xlsx';

type Row = (string | number | null)[];
type SourceRow = { sheet: string; row: number };
export type PreventiveTask = SourceRow & { machine: string; code: string; task: string; weeks: string[] };
export type SpareReview = SourceRow & {
  part: string;
  machine: string;
  quantity: number | null;
  minimum: number | null;
  issues: number | null;
  system: number | null;
};
const months = new Set('Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' '));
const cell = (value: Row[number] | undefined) => String(value ?? '').trim();
const number = (value: Row[number] | undefined) =>
  cell(value) !== '' && Number.isFinite(Number(value)) ? Number(value) : null;

export function readMaintenanceWorkbook(buffer: ArrayBuffer) {
  const workbook = read(buffer, { type: 'array' });
  const tasks: PreventiveTask[] = [];
  const spares: SpareReview[] = [];
  const countRows: SpareReview[] = [];
  for (const sheet of workbook.SheetNames) {
    const rows = utils.sheet_to_json<Row>(workbook.Sheets[sheet], { header: 1, defval: null, range: 0 });
    if (/engineering spares (list|stock sheet)/i.test(sheet)) {
      const countSheet = /stock sheet/i.test(sheet);
      rows.forEach((r, index) => {
        if (number(r[0]) === null || !cell(r[1])) return;
        const entry = {
          sheet, row: index + 1, part: cell(r[1]), machine: cell(r[5]),
          quantity: number(r[8]), minimum: countSheet ? null : number(r[9]),
          issues: countSheet ? number(r[9]) : null, system: countSheet ? number(r[10]) : null,
        };
        (countSheet ? countRows : spares).push(entry);
      });
      continue;
    }
    const monthRow = rows.findIndex(r => months.has(cell(r[3])));
    if (monthRow < 0) continue;
    rows.forEach((r, index) => {
      if (!months.has(cell(r[3])) || !rows[index + 1]) return;
      const machine = cell(rows[index - 2]?.[1]);
      const code = cell(rows[index + 1][1]);
      if (!code) return;
      const weeks = rows[index + 1];
      const periods: string[] = [];
      let month = '';
      for (let col = 3; col < weeks.length; col++) {
        if (months.has(cell(r[col]))) month = cell(r[col]);
        periods[col] = month && /^[1-5]$/.test(cell(weeks[col])) ? `${month} W${weeks[col]}` : '';
      }
      for (let line = index + 2; line < rows.length; line++) {
        const taskRow = rows[line];
        if (/schedule/i.test(cell(taskRow[3])) || months.has(cell(taskRow[3]))) break;
        const task = cell(taskRow[2]);
        if (!task || /^work to be executed$/i.test(task)) continue;
        tasks.push({
          sheet, row: line + 1, machine, code, task,
          weeks: periods.filter((period, col) => period && /^x$/i.test(cell(taskRow[col]))),
        });
      }
    });
  }
  return { tasks, spares, countRows };
}
