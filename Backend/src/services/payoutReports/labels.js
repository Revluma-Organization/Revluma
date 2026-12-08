'use strict';

// Report wording in English and Swedish. Only labels live here; numbers and
// dates are never translated, so both languages carry identical figures.

const MONTHS = {
  en: ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'],
  sv: ['januari', 'februari', 'mars', 'april', 'maj', 'juni', 'juli', 'augusti', 'september', 'oktober', 'november', 'december'],
};

const TYPES = {
  en: {
    CHARGE: 'Sale', REFUND: 'Refund', ADJUSTMENT: 'Adjustment', DISPUTE: 'Dispute', CHARGEBACK_FEE: 'Chargeback fee',
    CHARGEBACK_FEE_REFUND: 'Chargeback fee refund', DISPUTE_WITHDRAWAL: 'Dispute withdrawal', DISPUTE_REVERSAL: 'Dispute reversal',
    RESERVED_FUNDS: 'Reserved funds', RESERVED_FUNDS_REVERSAL: 'Reserved funds released', RESERVED_FUNDS_WITHDRAWAL: 'Reserved funds withdrawal',
    REFUND_FAILURE: 'Failed refund', REFUND_ADJUSTMENT: 'Refund adjustment', CHARGE_ADJUSTMENT: 'Sale adjustment',
    SHIPPING_LABEL: 'Shipping label', APPLICATION_FEE_REFUND: 'Fee refund', CURRENCY_CONVERSION: 'Currency conversion',
  },
  sv: {
    CHARGE: 'Försäljning', REFUND: 'Återbetalning', ADJUSTMENT: 'Justering', DISPUTE: 'Tvist', CHARGEBACK_FEE: 'Avgift för återkrav',
    CHARGEBACK_FEE_REFUND: 'Återbetald återkravsavgift', DISPUTE_WITHDRAWAL: 'Uttag vid tvist', DISPUTE_REVERSAL: 'Återförd tvist',
    RESERVED_FUNDS: 'Reserverade medel', RESERVED_FUNDS_REVERSAL: 'Frisläppta reserverade medel', RESERVED_FUNDS_WITHDRAWAL: 'Uttag av reserverade medel',
    REFUND_FAILURE: 'Misslyckad återbetalning', REFUND_ADJUSTMENT: 'Justering av återbetalning', CHARGE_ADJUSTMENT: 'Justering av försäljning',
    SHIPPING_LABEL: 'Fraktsedel', APPLICATION_FEE_REFUND: 'Återbetald avgift', CURRENCY_CONVERSION: 'Valutaväxling',
  },
};

const TEXT = {
  en: {
    documentTitle: 'Payout report',
    heading: 'Shopify Payments payout report',
    reportNo: 'Report no.',
    orgNo: 'Org. no.',
    vatNo: 'VAT no.',
    period: 'Period',
    store: 'Store',
    currency: 'Currency',
    timeZone: 'Time zone',
    summary: 'Summary',
    payoutsCount: 'Payouts paid to the bank',
    charges: 'Sales (charges)',
    refunds: 'Refunds',
    other: 'Adjustments and other',
    fees: 'Shopify Payments fees',
    net: 'Net paid to the bank',
    verifiedTitle: 'Verified to the cent',
    verified: (n) => `For each of the ${n} payout${n === 1 ? '' : 's'} below, the transactions Shopify assigned to it add up exactly to the amount Shopify paid to the bank.`,
    noPayouts: 'Shopify issued no payouts to the bank in this period.',
    payoutsTitle: 'Payouts (match these to the bank statement)',
    colDate: 'Date',
    colPayout: 'Payout ID',
    colCharges: 'Sales',
    colRefunds: 'Refunds',
    colOther: 'Other',
    colFees: 'Fees',
    colNet: 'Net to bank',
    colType: 'Type',
    colOrder: 'Order',
    colAmount: 'Amount',
    colFee: 'Fee',
    colNetShort: 'Net',
    colPaidOut: 'Paid out',
    bankRef: 'Bank ref.',
    total: 'Total',
    excludedTitle: 'Payouts not paid (excluded)',
    excludedNote: 'Shopify reports these payouts as failed or cancelled, so no money reached the bank. Their funds are paid out again in a later payout.',
    statusFAILED: 'Failed',
    statusCANCELED: 'Cancelled',
    statusPAID: 'Paid',
    statusSCHEDULED: 'Scheduled',
    statusIN_TRANSIT: 'In transit',
    notYetPaid: 'Not yet paid out',
    yearEndTitle: (month, lastDay) => `Year-end: ${month} transactions paid out after ${lastDay}`,
    yearEndNote: 'These transactions belong to this fiscal year but reached the bank in a payout issued after the period end (or are not paid out yet). Use them for the year-end cut-off.',
    yearEndNone: 'Every transaction processed in this period was paid out within the period.',
    detailTitle: 'Transactions in each payout',
    payoutLine: (id, date, net, currency) => `Payout ${id}  ·  ${date}  ·  Net ${net} ${currency}`,
    continued: '(continued)',
    detailTotal: (n) => `${n} transaction${n === 1 ? '' : 's'}, equal to the amount paid`,
    notesTitle: 'Notes',
    notes: (tz) => [
      'All amounts are taken from Shopify Payments unchanged, in the payout currency.',
      `A payout belongs to the month in which Shopify issued it (store time zone ${tz}). The bank may credit it a few days later. A payout can include sales from the end of the previous month.`,
      'Fees are deducted by Shopify before the payout. Shopify\u2019s fee invoices are in the Shopify admin under Finance > Payouts > Documents.',
      'Shopify Payments only. Payments through other providers (for example PayPal or Klarna) are not part of these payouts.',
    ],
    source: (when, domain) => `Source: Shopify Payments via the Shopify Admin API · retrieved ${when} · ${domain}`,
    fingerprintLabel: 'Data fingerprint (SHA-256)',
    page: (n, total) => `Page ${n} of ${total}`,
    supersedes: (v) => `Version ${v}. Replaces earlier versions of this report.`,
  },
  sv: {
    documentTitle: 'Utbetalningsrapport',
    heading: 'Utbetalningsrapport Shopify Payments',
    reportNo: 'Rapportnr',
    orgNo: 'Org.nr',
    vatNo: 'Momsreg.nr',
    period: 'Period',
    store: 'Butik',
    currency: 'Valuta',
    timeZone: 'Tidszon',
    summary: 'Sammanfattning',
    payoutsCount: 'Utbetalningar till banken',
    charges: 'Försäljning',
    refunds: 'Återbetalningar',
    other: 'Justeringar och övrigt',
    fees: 'Avgifter Shopify Payments',
    net: 'Netto utbetalt till banken',
    verifiedTitle: 'Avstämt på öret',
    verified: (n) => `${n === 1 ? 'För utbetalningen nedan' : `För var och en av de ${n} utbetalningarna nedan`} summerar transaktionerna som Shopify kopplat till den exakt till beloppet som Shopify betalat ut till banken.`,
    noPayouts: 'Shopify gjorde inga utbetalningar till banken under perioden.',
    payoutsTitle: 'Utbetalningar (stäm av mot kontoutdraget)',
    colDate: 'Datum',
    colPayout: 'Utbetalnings-ID',
    colCharges: 'Försäljning',
    colRefunds: 'Återbet.',
    colOther: 'Övrigt',
    colFees: 'Avgifter',
    colNet: 'Netto till bank',
    colType: 'Typ',
    colOrder: 'Order',
    colAmount: 'Belopp',
    colFee: 'Avgift',
    colNetShort: 'Netto',
    colPaidOut: 'Utbetald',
    bankRef: 'Bankref.',
    total: 'Summa',
    excludedTitle: 'Ej genomförda utbetalningar (exkluderade)',
    excludedNote: 'Shopify anger att dessa utbetalningar misslyckades eller avbröts, så inga pengar nådde banken. Medlen betalas ut igen i en senare utbetalning.',
    statusFAILED: 'Misslyckad',
    statusCANCELED: 'Avbruten',
    statusPAID: 'Betald',
    statusSCHEDULED: 'Schemalagd',
    statusIN_TRANSIT: 'På väg',
    notYetPaid: 'Ännu ej utbetald',
    yearEndTitle: (month, lastDay) => `Bokslut: transaktioner i ${month} utbetalda efter ${lastDay}`,
    yearEndNote: 'Dessa transaktioner hör till räkenskapsåret men nådde banken i en utbetalning efter periodens slut (eller är ännu inte utbetalda). Använd dem för periodiseringen vid bokslutet.',
    yearEndNone: 'Alla transaktioner under perioden betalades ut inom perioden.',
    detailTitle: 'Transaktioner per utbetalning',
    payoutLine: (id, date, net, currency) => `Utbetalning ${id}  ·  ${date}  ·  Netto ${net} ${currency}`,
    continued: '(forts.)',
    detailTotal: (n) => `${n} transaktion${n === 1 ? '' : 'er'}, lika med utbetalt belopp`,
    notesTitle: 'Noteringar',
    notes: (tz) => [
      'Alla belopp är hämtade oförändrade från Shopify Payments, i utbetalningens valuta.',
      `En utbetalning hör till den månad då Shopify gjorde den (butikens tidszon ${tz}). Banken kan bokföra den några dagar senare. En utbetalning kan innehålla försäljning från slutet av föregående månad.`,
      'Avgifterna dras av Shopify före utbetalning. Shopifys avgiftsfakturor finns i Shopify admin under Finance > Payouts > Documents.',
      'Endast Shopify Payments. Betalningar via andra leverantörer (till exempel PayPal eller Klarna) ingår inte i dessa utbetalningar.',
    ],
    source: (when, domain) => `Källa: Shopify Payments via Shopify Admin API · hämtat ${when} · ${domain}`,
    fingerprintLabel: 'Datafingeravtryck (SHA-256)',
    page: (n, total) => `Sida ${n} av ${total}`,
    supersedes: (v) => `Version ${v}. Ersätter tidigare versioner av rapporten.`,
  },
};

function labels(lang) {
  return TEXT[lang === 'sv' ? 'sv' : 'en'];
}

function monthName(period, lang) {
  const [year, month] = period.split('-').map(Number);
  return `${MONTHS[lang === 'sv' ? 'sv' : 'en'][month - 1]} ${year}`;
}

function typeLabel(type, lang) {
  const table = TYPES[lang === 'sv' ? 'sv' : 'en'];
  if (table[type]) return table[type];
  const words = String(type || '').toLowerCase().split('_').filter(Boolean).join(' ');
  return words ? words[0].toUpperCase() + words.slice(1) : '—';
}

function statusLabel(status, lang) {
  return labels(lang)[`status${status}`] || String(status || '');
}

module.exports = { labels, monthName, typeLabel, statusLabel, MONTHS };
