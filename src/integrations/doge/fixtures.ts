import type { DogeContractWire, DogeGrantWire, DogeLeaseWire, DogePaymentWire, DogeStatistics } from './source.ts';

/**
 * Real-response contract fixtures captured from https://api.doge.gov (2026-12-30)
 * preserving real upstream field values, null links, and empty fpds_link strings (D4, I6).
 */
export const dogeGrantFixtures: readonly DogeGrantWire[] = [
  {
    date: '3/1/2025',
    agency: 'USAID',
    recipient: 'GAVI FOUNDATION',
    value: 2630000000,
    savings: 1750000000,
    link: 'https://usaspending.gov/award/ASST_NON_7200GH22IO00006_7200',
    description: 'New GAVI Alliance PIO Agreement',
  },
  {
    date: '3/23/2025',
    agency: 'Department of Health and Human Services',
    recipient: 'TX DEPT OF STATE HEALTH SERVICES',
    value: 1535405092,
    savings: 877628206,
    link: null,
    description: 'CK19-1904 Epidemiology and Laboratory Capacity',
  },
  {
    date: '3/31/2025',
    agency: 'USAID',
    recipient: 'WORLD HEALTH ORGANIZATION',
    value: 1021000000,
    savings: 781361172,
    link: 'https://usaspending.gov/award/ASST_NON_7200GH22IO00003_7200',
    description: 'WHO Polio and Immunization II',
  },
];

export const dogeContractFixtures: readonly DogeContractWire[] = [
  {
    piid: 'N0016423F3004',
    agency: 'Navy',
    vendor: 'Booz Allen Hamilton',
    value: 220306334,
    description: 'Professional support services for PEO USC.',
    fpds_status: 'FUNDING ONLY ACTION',
    fpds_link:
      'https://www.fpds.gov/ezsearch/jsp/viewLinkController.jsp?agencyID=9700&PIID=N0016423F3004&modNumber=P00031&idvAgencyID=&idvPIID=N0017819D7264&contractType=AWARD',
    deleted_date: '10/3/2025',
    savings: 6529798,
  },
  {
    piid: 'Multiple PIIDs BIM',
    agency: 'Department of Defense',
    vendor: 'Multiple',
    value: 12500000000,
    description: 'BIM',
    fpds_status: 'NOT FOUND IN FPDS',
    fpds_link: '',
    deleted_date: '6/27/2025',
    savings: 4000000000,
  },
];

export const dogeLeaseFixtures: readonly DogeLeaseWire[] = [
  {
    date: '1/30/2025',
    location: 'SAN DIEGO, CA',
    sq_ft: 9563,
    description: 'True Termination- Vacant Space Buyout',
    value: 348817,
    savings: 4742953,
    agency: 'BU ALC TOB FRMS XPL',
  },
  {
    date: '2/25/2025',
    location: 'HYATTSVILLE, MD',
    sq_ft: 76372,
    description: 'True Termination- Move to Federal Space',
    value: 2568071,
    savings: 4390347,
    agency: 'DEPT OF TREASURY-BUREAU OF THE FISCAL SERVICE',
  },
];

export const dogeNullGrantFixture: DogeGrantWire = {
  date: null,
  agency: null,
  recipient: null,
  value: null,
  savings: null,
  link: null,
  description: null,
};

export const dogeNullContractFixture: DogeContractWire = {
  piid: null,
  agency: null,
  vendor: null,
  value: null,
  description: null,
  fpds_status: null,
  fpds_link: null,
  deleted_date: null,
  savings: null,
};

export const dogeNullLeaseFixture: DogeLeaseWire = {
  date: null,
  location: null,
  sq_ft: null,
  description: null,
  value: null,
  savings: null,
  agency: null,
};

export const dogePaymentFixtures: readonly DogePaymentWire[] = [
  {
    payment_date: '05/12/2025',
    payment_amt: -151.88,
    agency_name: 'NASA',
    award_description: '21-EEJ21-0005  TOWARD ENVIRONMENTALLY AND SOCIALLY EQUITABLE STORMWATER MANAGEMENT FEES',
    fain: '80NSSC22K1670',
    recipient_justification: 'This refund request is due to effort adjustments during the closeout review.',
    agency_lead_justification: 'Refund to government',
    org_name: 'TEXAS A&M UNIVERSITY CORPUS CHRISTI',
    generated_unique_award_id: 'ASST_NON_80NSSC22K1670_8000',
  },
  {
    payment_date: '05/12/2025',
    payment_amt: 4265.06,
    agency_name: 'NASA',
    award_description: '21-PMMST21-0002 - UPGRADE PRECIPITATION FEATURE DATABASES',
    fain: '80NSSC22K0591',
    recipient_justification: 'Reimbursement for Grant 80NSSC22K0591.\nSalaries and budget approved.',
    agency_lead_justification: 'The payment request aligns with the proposal budget and is approved.\n',
    org_name: 'TEXAS A&M UNIVERSITY CORPUS CHRISTI',
    generated_unique_award_id: 'ASST_NON_80NSSC22K0591_8000',
  },
  {
    payment_date: '04/23/2025',
    payment_amt: 1136394011.39,
    agency_name: 'HHS-CENTERS FOR MEDICARE & MEDICAID SERVICES',
    award_description: 'Not available',
    fain: null,
    recipient_justification: 'Reimbursement of Spent Funds.',
    agency_lead_justification: 'Non-discretionary program, not subject to EO 14222.',
    org_name: 'NY ST DEPT OF HEALTH',
    generated_unique_award_id: null,
  },
];

export const dogeNullPaymentFixture: DogePaymentWire = {
  payment_date: null,
  payment_amt: null,
  agency_name: null,
  award_description: null,
  fain: null,
  recipient_justification: null,
  agency_lead_justification: null,
  org_name: null,
  generated_unique_award_id: null,
};

export const dogeStatisticsFixture: DogeStatistics = {
  agency: [
    { agency_name: 'HHS-NATIONAL INSTITUTES OF HEALTH', count: 65817 },
    { agency_name: 'NASA', count: 3265 },
  ],
  request_date: [
    { date: '04/30/2025', count: 10919 },
    { date: '05/06/2025', count: 10287 },
  ],
  org_names: [
    { org_name: 'UNIVERSITY OF PITTSBURGH, THE', count: 4965 },
    { org_name: 'JOHNS HOPKINS UNIVERSITY', count: 2399 },
  ],
};

export const dogeNullStatisticsFixture: DogeStatistics = {
  agency: [{ agency_name: null, count: null }],
  request_date: [{ date: null, count: null }],
  org_names: [{ org_name: null, count: null }],
};
