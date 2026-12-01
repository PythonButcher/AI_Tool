// This local snapshot is the reader's entire input. All amounts are whole USD.
const expenseMetadata = {
  id: 'monthly-operating-expenses',
  title: 'Monthly Operating Expenses',
  collection: 'Finance',
  description: 'Actual spend against budget across five cost centers.',
  asOf: '2026-06-30',
  owner: 'Financial Planning',
  cadence: 'Monthly',
};

// Each cost center supplies [actual, budget] for January through June.
const costCenters = [
  { code: 'CC-010', name: 'Engineering', months: [[52300, 54500], [53700, 55200], [56300, 58500], [55600, 60000], [60500, 63100], [62150, 65000]] },
  { code: 'CC-020', name: 'Sales & Marketing', months: [[19100, 20200], [20600, 20800], [19850, 21500], [22100, 22500], [21750, 23000], [24050, 23500]] },
  { code: 'CC-030', name: 'Operations', months: [[15200, 16000], [15450, 16200], [16150, 16500], [16500, 17400], [18200, 18700], [18600, 19000]] },
  { code: 'CC-040', name: 'Corporate Services', months: [[12800, 13500], [13200, 13600], [13000, 13700], [13450, 14100], [13100, 14200], [13650, 14500]] },
  { code: 'CC-050', name: 'Customer Success', months: [[8200, 9000], [9000, 9200], [9250, 9400], [9450, 9500], [9600, 9800], [10000, 10000]] },
];

const periods = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun'].map((label, index) => {
  const id = `2026-0${index + 1}`;
  const rows = costCenters.map(({ code, name, months }) => {
    const [actual, budget] = months[index];
    return { code, name, actual, budget, remaining: budget - actual };
  });
  const actual = rows.reduce((sum, row) => sum + row.actual, 0);
  const budget = rows.reduce((sum, row) => sum + row.budget, 0);
  const name = new Intl.DateTimeFormat('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' })
    .format(new Date(id + '-01T00:00:00Z'));
  return { id, label, name, rows, actual, budget, remaining: budget - actual };
});

export const expenseReport = { ...expenseMetadata, periods };
export const catalog = [
  expenseReport,
  {
    id: 'fulfillment-performance',
    title: 'Fulfillment Performance',
    collection: 'Operations',
    description: 'Order throughput, cycle times and on-time delivery.',
    cadence: 'Weekly',
  },
  {
    id: 'sales-pipeline-coverage',
    title: 'Sales Pipeline Coverage',
    collection: 'Commercial',
    description: 'Pipeline health and coverage by sales territory.',
    cadence: 'Monthly',
  },
];

export const reportPath = '/reports/' + expenseReport.id;
const calendarDate = new Intl.DateTimeFormat('en-US', {
  month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC',
});
export const formatDate = (isoDate) => calendarDate.format(new Date(isoDate + 'T00:00:00Z'));
const currency = new Intl.NumberFormat('en-US', {
  style: 'currency', currency: 'USD', maximumFractionDigits: 0,
});
export const money = (value) => currency.format(value);
