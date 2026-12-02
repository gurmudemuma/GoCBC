// BICs for the bank choices exposed by the contract form's BankSelect.
// Keep the API's MT103 sender resolution aligned with ui/src/utils/banks.ts.
const BANK_BICS: Record<string, string> = {
  'commercial bank of ethiopia': 'CBETETAA',
  'bank of abyssinia': 'ABYSETAA',
  'dashen bank': 'DASHETAA',
  'awash international bank': 'AWINETAA',
  'wegagen bank': 'WEGAETAA',
  'united bank': 'UNTDETAA',
  'nib international bank': 'NIIBETAA',
  'cooperative bank of oromia': 'CBORETAA',
  'lion international bank': 'LIBSETAA',
  'zemen bank': 'ZEMEETAA',
  'bunna international bank': 'BUINETAA',
  'berhan international bank': 'BIIBETAA',
  'abay bank': 'ABAYETAA',
  'addis international bank': 'AIBSETAA',
  'enat bank': 'ENATETAA',
  'jpmorgan chase bank': 'CHASUS33',
  'bank of america': 'BOFAUS3N',
  'citibank n.a.': 'CITIUS33',
  'wells fargo bank': 'WFBIUS6S',
  'hsbc bank plc': 'HSBCGB2L',
  'barclays bank plc': 'BARCGB22',
  'standard chartered bank': 'SCBLGB2L',
  'deutsche bank ag': 'DEUTDEFF',
  'commerzbank ag': 'COBADEFF',
  'bnp paribas': 'BNPAFRPP',
  'société générale': 'SOGEFRPP',
  'ing bank n.v.': 'INGBNL2A',
  'rabobank': 'RABONL2U',
  'ubs switzerland ag': 'UBSWCHZH',
  'credit suisse ag': 'CRESCHZZ',
  'industrial and commercial bank of china': 'ICBKCNBJ',
  'bank of china': 'BKCHCNBJ',
  'mufg bank ltd': 'BOTKJPJT',
  'mizuho bank ltd': 'MHCBJPJT',
  'dbs bank ltd': 'DBSSSGSG',
  'oversea-chinese banking corporation': 'OCBCSGSG',
  'emirates nbd': 'EBILAEAD',
  'first abu dhabi bank': 'NBADAEAA',
  'standard bank of south africa': 'SBZAZAJJ',
  'absa bank limited': 'ABSAZAJJ',
  'kenya commercial bank': 'KCBLKENX',
  'equity bank kenya': 'EQBLKENA',
};

const normalizeBankName = (name: string): string =>
  String(name || '').trim().toLocaleLowerCase().replace(/\s+/g, ' ');

export const getBankBICByName = (name: string): string | undefined =>
  BANK_BICS[normalizeBankName(name)];

export const normalizeBankNameForComparison = normalizeBankName;
