// @ts-check
/** The board's Status options, in the order a car moves through them. */
export const STATUS_ORDER = Object.freeze(['Todo', 'In Progress', 'Ready for Deployment', 'Done']);

// By id, as the columns get renamed for reading; a field not listed is found by its name.
/** @type {Record<string, string>} */
export const FIELD_IDS = {
  Version: 'PVTF_lAHODiDm884BjIEozhkuciI',
  'PR to live (min)': 'PVTF_lAHODiDm884BjIEozhkucjk',
  Rounds: 'PVTF_lAHODiDm884BjIEozhkuckE',
  'Test runs': 'PVTF_lAHODiDm884BjIEozhkucmU',
  'Passed (%)': 'PVTF_lAHODiDm884BjIEozhkucpA',
  'Findings real': 'PVTF_lAHODiDm884BjIEozhkucpE',
  'Findings false': 'PVTF_lAHODiDm884BjIEozhkucqA',
  'Cost (USD)': 'PVTF_lAHODiDm884BjIEozhkucss',
  'To Pay (USD)': 'PVTF_lAHODiDm884BjIEozhkvVQU',
  'API price (USD)': 'PVTF_lAHODiDm884BjIEozhkviyc',
  'Human equivalent (h)': 'PVTF_lAHODiDm884BjIEozhkvizY',
  Live: 'PVTF_lAHODiDm884BjIEozhkucto',
  Train: 'PVTSSF_lAHODiDm884BjIEozhku5XA',
  'Car #': 'PVTF_lAHODiDm884BjIEozhkv62g',
  'Tests passed (%)': 'PVTF_lAHODiDm884BjIEozhk59iA',
  'Flaky runs': 'PVTF_lAHODiDm884BjIEozhk59j8',
  'Dev Time (min)': 'PVTF_lAHODiDm884BjIEozhk6PbE',
  'Release Time (min)': 'PVTF_lAHODiDm884BjIEozhk6PcA',
  Status: 'PVTSSF_lAHODiDm884BjIEozhh9l14',
};
