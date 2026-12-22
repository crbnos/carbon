// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import {
  computeExternalLineHash,
  parseBai2Statement,
  parseBankStatement,
  parseCamt053Statement,
  parseCsvStatement,
  parseMt940Statement,
  parseOfxStatement,
  sha256Hex
} from "./parse-statement";

describe("sha256Hex & computeExternalLineHash", () => {
  it("matches standard NIST SHA-256 vectors", () => {
    expect(sha256Hex("")).toBe(
      "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
    );
    expect(sha256Hex("abc")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
    );
  });

  it("produces identical hashes across whitespace/case differences while distinguishing same-day occurrences", () => {
    const first = computeExternalLineHash({
      transactionDate: "2026-10-15",
      amount: -25,
      currencyCode: "usd",
      memo: "Wire   Fee",
      occurrenceIndex: 0
    });
    const normalized = computeExternalLineHash({
      transactionDate: "2026-10-15",
      amount: -25.0,
      currencyCode: "USD",
      memo: "wire fee",
      occurrenceIndex: 0
    });
    const secondFee = computeExternalLineHash({
      transactionDate: "2026-10-15",
      amount: -25,
      currencyCode: "USD",
      memo: "Wire Fee",
      occurrenceIndex: 1
    });
    expect(first).toBe(normalized);
    expect(first).not.toBe(secondFee);
  });
});

describe("parseCsvStatement", () => {
  it("parses split debit/credit columns, quoted commas, and identical same-day fees with stable dedupe hashes", () => {
    const csv = [
      "Date,Description,Check #,Debit,Credit,Reference",
      '10/01/2026,"Acme Steel, Inc. - Wire",,2500.00,,WIRE-901',
      '10/02/2026,"Customer Deposit - Batch #4",,,4250.50,DEP-11',
      '10/03/2026,"Wire Fee",,25.00,,',
      '10/03/2026,"Wire Fee",,25.00,,',
      '10/04/2026,"Check #4012",4012,(1200.00),,'
    ].join("\r\n");

    const parsed = parseCsvStatement(csv, {
      currencyCode: "USD",
      mapping: {
        dateColumn: "Date",
        descriptionColumn: "Description",
        checkNumberColumn: "Check #",
        debitColumn: "Debit",
        creditColumn: "Credit",
        referenceColumn: "Reference",
        dateFormat: "MDY"
      }
    });

    expect(parsed.warnings).toEqual([]);
    expect(parsed.startDate).toBe("2026-10-01");
    expect(parsed.endDate).toBe("2026-10-04");
    expect(
      parsed.lines.map((l) => [l.transactionDate, l.amount, l.checkNumber])
    ).toEqual([
      ["2026-10-01", -2500, null],
      ["2026-10-02", 4250.5, null],
      ["2026-10-03", -25, null],
      ["2026-10-03", -25, null],
      ["2026-10-04", -1200, "4012"]
    ]);
    // Two identical same-day fees get distinct hashes so both import
    expect(parsed.lines[2]!.externalLineHash).not.toBe(
      parsed.lines[3]!.externalLineHash
    );
    // Re-parsing an overlapping file yields identical hashes so re-upload deduplicates
    const reparsed = parseCsvStatement(csv, {
      currencyCode: "USD",
      mapping: {
        dateColumn: "Date",
        descriptionColumn: "Description",
        checkNumberColumn: "Check #",
        debitColumn: "Debit",
        creditColumn: "Credit",
        referenceColumn: "Reference",
        dateFormat: "MDY"
      }
    });
    expect(reparsed.lines.map((l) => l.externalLineHash)).toEqual(
      parsed.lines.map((l) => l.externalLineHash)
    );
  });

  it("inverts signs for credit card CSV exports where charges are positive and payments are negative", () => {
    const ccCsv = [
      "Post Date,Merchant,Amount",
      "2026-10-10,McMaster-Carr,312.45",
      "2026-10-15,Autopay Thank You,-1000.00"
    ].join("\n");

    const parsed = parseBankStatement({
      format: "CSV",
      content: ccCsv,
      currencyCode: "USD",
      csvMapping: {
        dateColumn: "Post Date",
        counterpartyColumn: "Merchant",
        amountColumn: "Amount",
        dateFormat: "ISO",
        amountSignConvention: "inverted"
      }
    });

    // Charge credits CC liability -> negative; Payment debits CC liability -> positive
    expect(parsed.lines.map((l) => [l.counterpartyName, l.amount])).toEqual([
      ["McMaster-Carr", -312.45],
      ["Autopay Thank You", 1000]
    ]);
  });
});

describe("parseOfxStatement", () => {
  it("parses OFX 1.x SGML bank statements with FITID, check numbers, and closing balance", () => {
    const ofx = `OFXHEADER:100
DATA:OFXSGML
<OFX>
<BANKMSGSRSV1>
<STMTTRNRS>
<STMTRS>
<CURDEF>USD
<BANKTRANLIST>
<DTSTART>20261001000000[-5:EST]
<DTEND>20261031000000[-5:EST]
<STMTTRN>
<TRNTYPE>CHECK
<DTPOSTED>20261005120000[-5:EST]
<TRNAMT>-1450.00
<FITID>202610050001
<CHECKNUM>4012
<NAME>Fastenal Co &amp; Supply
<MEMO>Check 4012
</STMTTRN>
<STMTTRN>
<TRNTYPE>CREDIT
<DTPOSTED>20261012120000[-5:EST]
<TRNAMT>9800.25
<FITID>202610120002
<REFNUM>ACH-8821
<NAME>Apex Aerospace
</STMTTRN>
</BANKTRANLIST>
<LEDGERBAL>
<BALAMT>48350.25
</LEDGERBAL>
</STMTRS>
</STMTTRNRS>
</BANKMSGSRSV1>
</OFX>`;

    const parsed = parseOfxStatement(ofx);
    expect(parsed.currencyCode).toBe("USD");
    expect(parsed.startDate).toBe("2026-10-01");
    expect(parsed.endDate).toBe("2026-10-31");
    expect(parsed.closingBalance).toBe(48350.25);
    expect(parsed.lines).toHaveLength(2);
    expect(parsed.lines[0]).toMatchObject({
      transactionDate: "2026-10-05",
      amount: -1450,
      checkNumber: "4012",
      counterpartyName: "Fastenal Co & Supply",
      externalId: "202610050001"
    });
    expect(parsed.lines[1]).toMatchObject({
      transactionDate: "2026-10-12",
      amount: 9800.25,
      reference: "ACH-8821",
      counterpartyName: "Apex Aerospace",
      externalId: "202610120002"
    });
  });
});

describe("parseCamt053Statement", () => {
  it("parses ISO 20022 camt.053 entries, balances, CRDT/DBIT indicators, and check numbers", () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.02">
  <BkToCstmrStmt>
    <Stmt>
      <Acct><Ccy>EUR</Ccy></Acct>
      <Bal>
        <Tp><CdOrPrtry><Cd>OPBD</Cd></CdOrPrtry></Tp>
        <Amt Ccy="EUR">10000.00</Amt>
        <CdtDbtInd>CRDT</CdtDbtInd>
      </Bal>
      <Bal>
        <Tp><CdOrPrtry><Cd>CLBD</Cd></CdOrPrtry></Tp>
        <Amt Ccy="EUR">11250.00</Amt>
        <CdtDbtInd>CRDT</CdtDbtInd>
      </Bal>
      <Ntry>
        <Amt Ccy="EUR">2000.00</Amt>
        <CdtDbtInd>CRDT</CdtDbtInd>
        <BookgDt><Dt>2026-10-14</Dt></BookgDt>
        <ValDt><Dt>2026-10-15</Dt></ValDt>
        <AcctSvcrRef>SEPA-CR-100</AcctSvcrRef>
        <NtryDtls><TxDtls>
          <Refs><EndToEndId>INV-2026-044</EndToEndId></Refs>
          <RltdPties><Dbtr><Nm>Bavaria Precision GmbH</Nm></Dbtr></RltdPties>
          <RmtInf><Ustrd>Payment INV-2026-044</Ustrd></RmtInf>
        </TxDtls></NtryDtls>
      </Ntry>
      <Ntry>
        <Amt Ccy="EUR">750.00</Amt>
        <CdtDbtInd>DBIT</CdtDbtInd>
        <BookgDt><Dt>2026-10-18</Dt></BookgDt>
        <AcctSvcrRef>SEPA-DB-101</AcctSvcrRef>
        <NtryDtls><TxDtls>
          <Refs><ChqNb>00991</ChqNb></Refs>
          <RltdPties><Cdtr><Nm>Nordic Alloys AB</Nm></Cdtr></RltdPties>
        </TxDtls></NtryDtls>
      </Ntry>
    </Stmt>
  </BkToCstmrStmt>
</Document>`;

    const parsed = parseCamt053Statement(xml);
    expect(parsed.currencyCode).toBe("EUR");
    expect(parsed.openingBalance).toBe(10000);
    expect(parsed.closingBalance).toBe(11250);
    expect(parsed.lines).toHaveLength(2);
    expect(parsed.lines[0]).toMatchObject({
      transactionDate: "2026-10-14",
      valueDate: "2026-10-15",
      amount: 2000,
      currencyCode: "EUR",
      counterpartyName: "Bavaria Precision GmbH",
      reference: "INV-2026-044",
      memo: "Payment INV-2026-044",
      externalId: "SEPA-CR-100"
    });
    expect(parsed.lines[1]).toMatchObject({
      transactionDate: "2026-10-18",
      amount: -750,
      checkNumber: "00991",
      counterpartyName: "Nordic Alloys AB",
      externalId: "SEPA-DB-101"
    });
  });
});

describe("parseBai2Statement", () => {
  it("parses BAI2 summary balances, credit/debit type codes, implied decimals, and 88 continuations", () => {
    const bai2 = [
      "01,BANK,CORP,261031,0800,1,,,2/",
      "02,CORP,BANK,1,261031,0800,USD,2/",
      "03,123456789,USD,010,5000000,,,015,5275000,,,/",
      "16,195,400000,0,BNKREF1,WIREIN-7,INCOMING WIRE/",
      "88,ORIG: ACME AEROSPACE INV 101/",
      "16,475,125000,0,BNKREF2,4012,CHECK PAID/",
      "49,5275000,5/",
      "98,5275000,1,7/",
      "99,5275000,1,9/"
    ].join("\n");

    const parsed = parseBai2Statement(bai2);
    expect(parsed.currencyCode).toBe("USD");
    expect(parsed.openingBalance).toBe(50000);
    expect(parsed.closingBalance).toBe(52750);
    expect(parsed.lines).toHaveLength(2);
    expect(parsed.lines[0]).toMatchObject({
      transactionDate: "2026-10-31",
      amount: 4000,
      reference: "WIREIN-7",
      externalId: "BNKREF1",
      memo: "INCOMING WIRE ORIG: ACME AEROSPACE INV 101"
    });
    expect(parsed.lines[1]).toMatchObject({
      transactionDate: "2026-10-31",
      amount: -1250,
      checkNumber: "4012",
      externalId: "BNKREF2"
    });
  });
});

describe("parseMt940Statement", () => {
  it("parses MT940 opening/closing balances, :61: debit/credit lines, year-boundary entry dates, and structured :86: subfields", () => {
    const mt940 = [
      ":20:STMT202601",
      ":25:DE89370400440532013000",
      ":60F:C260101EUR20000,00",
      ":61:2601021231D1500,50NTRFINV-88//BANKREF-1",
      ":86:166?20INVOICE 88 STEEL?32KRUPP METALS GMBH",
      ":61:260105C3200,00NTRFCUST-9//BANKREF-2",
      ":86:051?20SETTLEMENT?32SIEMENS AG",
      ":62F:C260131EUR21699,50"
    ].join("\n");

    const parsed = parseMt940Statement(mt940);
    expect(parsed.currencyCode).toBe("EUR");
    expect(parsed.openingBalance).toBe(20000);
    expect(parsed.closingBalance).toBe(21699.5);
    expect(parsed.lines).toHaveLength(2);
    expect(parsed.lines[0]).toMatchObject({
      transactionDate: "2025-12-31",
      valueDate: "2026-01-02",
      amount: -1500.5,
      counterpartyName: "KRUPP METALS GMBH",
      memo: "INVOICE 88 STEEL",
      reference: "INV-88",
      externalId: "BANKREF-1"
    });
    expect(parsed.lines[1]).toMatchObject({
      transactionDate: "2026-01-05",
      amount: 3200,
      counterpartyName: "SIEMENS AG",
      reference: "CUST-9",
      externalId: "BANKREF-2"
    });
  });
});
