// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import {
  bankStatementRow,
  bankTransactionIdHash,
  computeExternalLineHash,
  parseBai2Statement,
  parseBankStatement,
  parseCamt053Statement,
  parseCsvStatement,
  parseMt940Statement,
  parseOfxStatement,
  parseStatementAmount
} from "./parse-statement";

describe("computeExternalLineHash", () => {
  const key =
    "141d67e34fda012edb01568403ed32a735071db303370e663b09fdece0b71447";
  it("identifies a removal by the same key as a posted bank transaction", () => {
    expect(bankTransactionIdHash(" bank-55 ")).toBe(key);
    expect(bankTransactionIdHash("NOTPROVIDED")).toBeNull();
    expect(
      bankStatementRow({
        externalId: "bank-55",
        transactionDate: "2026-10-15",
        amount: -25,
        currencyCode: "USD",
        memo: "Wire Fee"
      })
    ).toEqual({
      externalLineHash: key,
      transactionDate: "2026-10-15",
      amount: -25,
      currencyCode: "USD",
      memo: "Wire Fee",
      valueDate: null,
      reference: null,
      counterpartyName: null,
      checkNumber: null
    });
  });

  it("keeps a bank ID stable across corrections and distinguishes small amounts without an ID", () => {
    const line = {
      transactionDate: "2026-10-01",
      currencyCode: "KWD",
      amount: 1.234
    };
    const changed = { ...line, amount: 1.233 };
    expect(computeExternalLineHash(line)).not.toBe(
      computeExternalLineHash(changed)
    );
    expect(computeExternalLineHash({ ...line, externalId: "bank-55" })).toBe(
      computeExternalLineHash({
        ...changed,
        transactionDate: "2026-10-02",
        externalId: "bank-55"
      })
    );
  });

  it("recognizes stored transactions by bank ID or repeated fee number", () => {
    const fee = {
      transactionDate: "2026-10-15",
      currencyCode: "USD",
      amount: -25,
      memo: "Wire Fee"
    };
    expect(computeExternalLineHash({ ...fee, externalId: "bank-55" })).toBe(
      key
    );
    expect(computeExternalLineHash({ ...fee, occurrenceIndex: 1 })).toBe(
      "1a9a46e9abf3ad920e869f67623c66fedc299bca0af093ae43ce80fd35440db1"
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

describe("parseStatementAmount", () => {
  it("rejects a minor unit lost when the bank's decimal text is converted to a number", () => {
    expect(parseStatementAmount("90000000000000.01", 2, "USD")).toBeNull();
    expect(parseStatementAmount("-00001.020", 2, "USD")).toBe(-1.02);
    expect(
      parseBai2Statement(
        [
          "01,BANK,CORP,261031,0800,1,,,2/",
          "02,CORP,BANK,1,261031,0800,USD,2/",
          "03,0010,USD,/",
          "16,195,9000000000000001,0,A,B,WIRE/",
          "49,9000000000000001,3/",
          "98,9000000000000001,1,5/",
          "99,9000000000000001,1,7/"
        ].join("\n")
      ).warnings
    ).toHaveLength(1);
  });

  it("checks currency labels against the destination before accepting a number", () => {
    expect(parseStatementAmount("USD 123.45", 2, "USD")).toBe(123.45);
    expect(parseStatementAmount("123.45 CAD", 2, "USD")).toBeNull();
    expect(parseStatementAmount("€123.45", 2, "USD")).toBeNull();
    expect(parseStatementAmount("9007199254740993")).toBeNull();
  });

  it.each(["12x34", "100 DR", "(100)-", "2,30,00", "12 34", "1e3", "1,234"])(
    "refuses a malformed or ambiguous amount %s",
    (raw) => {
      expect(parseStatementAmount(raw)).toBeNull();
    }
  );

  it.each([
    ["1,234.56", 1234.56],
    ["(1.234,56)", -1234.56],
    ["1.234", 1.234]
  ] as const)("preserves the value of %s", (raw, expected) => {
    expect(parseStatementAmount(raw)).toBe(expected);
  });
});

describe("parseCsvStatement", () => {
  it("uses the earliest and latest valid transaction dates without reordering a headerless CSV", () => {
    // Banks can export newest first and put line breaks inside a description.
    const result = parseCsvStatement(
      '10/03/2026,12,"Wire\nfee",\r10/01/2026,5,Check,\r10/05/2026,8,Fee,invalid',
      {
        currencyCode: "USD",
        mapping: {
          hasHeader: false,
          dateColumn: 0,
          amountColumn: 1,
          descriptionColumn: 2,
          valueDateColumn: 3
        }
      }
    );
    expect(result).toMatchObject({
      startDate: "2026-10-01",
      endDate: "2026-10-03",
      lines: [
        { transactionDate: "2026-10-03", memo: "Wire\nfee" },
        { transactionDate: "2026-10-01", memo: "Check" }
      ]
    });
    expect(result.warnings).toHaveLength(1);
  });

  it("requires YYYY-MM-DD when the CSV mapping explicitly selects ISO", () => {
    const result = parseCsvStatement(
      "Date,Amount\n03/04/2026,10\n2026-04-03,20\n2026-04-03 invalid,30",
      {
        currencyCode: "USD",
        mapping: {
          dateColumn: "Date",
          amountColumn: "Amount",
          dateFormat: "ISO"
        }
      }
    );
    expect(result.lines.map((line) => line.transactionDate)).toEqual([
      "2026-04-03"
    ]);
    expect(result.warnings).toHaveLength(2);
  });

  it("rejects duplicate mapped headers after trimming and folding case", () => {
    expect(() =>
      parseCsvStatement("Date,Amount, AMOUNT \n12/03/2026,10,-99", {
        currencyCode: "USD",
        mapping: { dateColumn: "Date", amountColumn: "Amount" }
      })
    ).toThrow(/duplicate.*amount/i);
  });

  it.each(["Pending", "PENDING", "pending", " pEnDiNg "])(
    "refuses the entire CSV when a later row has status %s",
    (status) => {
      const parse = (value: string) =>
        parseCsvStatement(
          `Bank export\nDate,Amount, STATUS ,Memo\n12/28/2026,5,Posted,Pending\n12/29/2026,10.22,"${value}",Deposit`,
          {
            currencyCode: "USD",
            mapping: {
              skipRows: 1,
              dateColumn: "Date",
              amountColumn: "Amount",
              descriptionColumn: "Memo"
            }
          }
        );
      expect(() => parse(status)).toThrow(/CSV row 4.*pending/i);
      expect(parse("Booked").lines).toMatchObject([
        { amount: 5, memo: "Pending" },
        { amount: 10.22, memo: "Deposit" }
      ]);
    }
  );

  it.each([
    "Date,Value,Account\n2026-10-01,2,0010\n2026-10-01,3,0020",
    "Date,Value,Account\n2026-10-01,1,200,0010",
    'Date,Value,Account\n2026-10-01,2,"0010',
    "Date,Value,Missing\n2026-10-01,2,0010"
  ])("refuses unverified or shifted CSV account columns in %s", (content) => {
    expect(() =>
      parseCsvStatement(content, {
        currencyCode: "USD",
        accountNumber: "0010",
        mapping: {
          dateColumn: "Date",
          amountColumn: "Value",
          accountNumberColumn: "Account"
        }
      })
    ).toThrow();
  });

  it("keeps three-place transactions distinct and reports rows outside the configured precision", () => {
    const result = parseBankStatement({
      format: "CSV",
      currencyCode: "KWD",
      currencyDecimals: 3,
      content:
        "Date,Value\n2026-10-01,1.234\n2026-10-01,1.233\n2026-10-02,1.2345",
      csvMapping: { dateColumn: "Date", amountColumn: "Value" }
    });
    expect(result.lines.map((line) => line.amount)).toEqual([1.234, 1.233]);
    expect(
      new Set(result.lines.map((line) => line.externalLineHash)).size
    ).toBe(2);
    expect(result.warnings).toHaveLength(1);
  });

  it("does not turn a malformed or conflicting debit into a deposit", () => {
    const result = parseCsvStatement(
      "Date,Debit,Credit\n2026-10-01,12x34,100\n2026-10-02,10,20",
      {
        currencyCode: "USD",
        mapping: {
          dateColumn: "Date",
          debitColumn: "Debit",
          creditColumn: "Credit"
        }
      }
    );
    expect(result.lines).toEqual([]);
    expect(result.warnings).toHaveLength(2);
  });

  it("parses split debit/credit columns, quoted commas, and identical same-day fees with stable dedupe hashes", () => {
    const csv = [
      "Date,Description,Check #,Debit,Credit,Reference",
      '10/01/2026,"Acme Steel, Inc. - Wire",,2500.00,,WIRE-901',
      '10/02/2026,"Customer Deposit - Batch #4",,,4250.50,DEP-11',
      '10/03/2026,"Wire Fee",,25.00,,',
      '10/03/2026,"Wire Fee",,25.00,,',
      '10/04/2026,"Check #4012",4012,(1200.00),,'
    ].join("\r\n");

    const parse = () =>
      parseCsvStatement(csv, {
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
    const parsed = parse();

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
    // Both fees must import, but uploading the same file again must add neither.
    expect(parsed.lines[2]!.externalLineHash).not.toBe(
      parsed.lines[3]!.externalLineHash
    );
    expect(parse()).toEqual(parsed);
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

describe("statement destination", () => {
  it.each([
    ["CSV", "Date,Amount,Account\n12/03/2026,10,****0010"],
    ["OFX", "<BANKACCTFROM><ACCTID>XXXX-0010</BANKACCTFROM>"],
    ["CAMT053", "<Acct><Id><Othr><Id>000010</Id></Othr></Id></Acct>"],
    ["BAI2", "03,1230010,USD,/"],
    ["MT940", ":25:•••• 0010"]
  ] as const)(
    "checks the last four digits of %s identifiers",
    (format, content) => {
      const parse = (accountNumberLast4: string) =>
        parseBankStatement({
          format,
          content,
          currencyCode: "USD",
          accountNumberLast4,
          csvMapping: {
            dateColumn: "Date",
            amountColumn: "Amount",
            accountNumberColumn: "Account"
          }
        });
      expect(parse("0010").accountVerification).toBe("last4");
      expect(() => parse("1010")).toThrow(/selected bank account/i);
    }
  );

  it("compares full IBANs even when the last four digits agree", () => {
    const parse = (iban: string) =>
      parseBankStatement({
        format: "CAMT053",
        content: "<Acct><Id><IBAN>DE89370400440532013000</IBAN></Id></Acct>",
        currencyCode: "EUR",
        iban,
        accountNumberLast4: "3000"
      });
    expect(parse("de89 3704 0044 0532 0130 00").accountVerification).toBe(
      "full"
    );
    expect(() => parse("DE89370400440532023000")).toThrow(
      /selected bank account/i
    );
  });

  it("does not claim a match without comparable identifiers", () => {
    expect(
      parseOfxStatement("<CURDEF>USD", { accountNumberLast4: "0010" })
        .accountVerification
    ).toBe("unverified");
    expect(
      parseOfxStatement("<CURDEF>USD<ACCTID>0010").accountVerification
    ).toBe("unverified");
    expect(
      parseOfxStatement("<CURDEF>USD<ACCTID>AC0010", {
        iban: "DE89370400440532013000"
      }).accountVerification
    ).toBe("unverified");
  });

  it("checks a masked IBAN against the stored suffix without requiring a separate last four", () => {
    const parse = (last4: string) =>
      parseMt940Statement(`:25:DE89 XXXX XXXX XXXX XX${last4}`, {
        defaultCurrencyCode: "EUR",
        iban: "DE89370400440532013000"
      });
    expect(parse("3000").accountVerification).toBe("last4");
    expect(() => parse("4000")).toThrow(/selected bank account/i);
  });

  it.each([
    [
      "OFX",
      "<STMTRS><CURDEF>USD</CURDEF></STMTRS><STMTRS><CURDEF>EUR</CURDEF></STMTRS>"
    ],
    [
      "CAMT053",
      "<Stmt><Acct><Ccy>USD</Ccy></Acct></Stmt><Stmt><Acct><Ccy>USD</Ccy></Acct></Stmt>"
    ],
    ["BAI2", "03,123,USD,/\n03,456,USD,/"],
    ["MT940", ":25:123\n:25:456"]
  ] as const)(
    "rejects a second statement or account in %s",
    (format, content) => {
      expect(() =>
        parseBankStatement({ format, content, currencyCode: "USD" })
      ).toThrow(/multiple/i);
    }
  );

  it.each([
    ["CSV", "Date,Amount,Currency\n2026-10-01,100,CAD"],
    ["OFX", "<STMTRS><CURDEF>CAD</CURDEF></STMTRS>"],
    [
      "CAMT053",
      "<Acct><Ccy>USD</Ccy></Acct><Ntry><Amt Ccy='CAD'>1</Amt><CdtDbtInd>DBIT</CdtDbtInd><BookgDt><Dt>2026-10-01</Dt></BookgDt></Ntry>"
    ],
    ["BAI2", "03,123,CAD,/"],
    ["MT940", ":60F:C260101USD20000,00\n:62F:C260131CAD20000,00"]
  ] as const)(
    "rejects a %s amount in a different currency from the bank account",
    (format, content) => {
      expect(() =>
        parseBankStatement({
          format,
          content,
          currencyCode: "USD",
          csvMapping: {
            dateColumn: "Date",
            amountColumn: "Amount",
            currencyColumn: "Currency"
          }
        })
      ).toThrow(/currency/i);
    }
  );

  it("verifies the destination account without dropping leading zeros", () => {
    const ofx =
      "<STMTRS><CURDEF>USD<BANKACCTFROM><ACCTID>0010</BANKACCTFROM></STMTRS>";
    const parse = (accountNumber: string) =>
      parseBankStatement({
        format: "OFX",
        content: ofx,
        currencyCode: "USD",
        accountNumber
      });
    expect(parse("0010").currencyCode).toBe("USD");
    expect(() => parse("10")).toThrow(/account/i);
  });
});

describe("parseOfxStatement", () => {
  const credit = (amount: number) =>
    `<STMTTRN><DTPOSTED>20261005</DTPOSTED><TRNAMT>${amount}</TRNAMT><FITID>00${amount}</FITID><CHECKNUM>0007</CHECKNUM></STMTTRN>`;
  const statement = (entries: string) =>
    `<OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS><CURDEF>USD</CURDEF><BANKTRANLIST>${entries}</BANKTRANLIST></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>`;

  it("reads OFX tags with whitespace and ignores transactions in comments and CDATA", () => {
    const second = credit(100)
      .replaceAll("STMTTRN>", "STMTTRN >")
      .replace("0007", "000&#55;");
    const xml = statement(
      `${credit(5)}<!--${credit(90)}-->${second}<![CDATA[${credit(200)}]]>`
    );
    expect(parseOfxStatement(xml).lines).toMatchObject([
      { amount: 5, externalId: "005", checkNumber: "0007" },
      { amount: 100, externalId: "00100", checkNumber: "0007" }
    ]);
  });

  it.each([
    statement(credit(5).replace("</TRNAMT>", "")),
    statement(credit(5)).replaceAll(/<\/?BANKTRANLIST>/g, ""),
    statement(credit(5).replace("0007", "&unknown;")),
    "<!DOCTYPE OFX>" + statement(credit(5))
  ])("refuses incomplete or unsafe OFX documents", (xml) => {
    expect(() => parseOfxStatement(xml)).toThrow();
  });

  it.each(["STMTTRNP", "BANKTRANLISTP"])(
    "explains the pending %s entry instead of returning only posted OFX transactions",
    (tag) => {
      const pending = `<${tag}><TRNAMT>100</TRNAMT></${tag}>`;
      expect(() => parseOfxStatement(statement(credit(5) + pending))).toThrow(
        /Pending OFX.*booked/
      );
    }
  );

  it("keeps legacy SGML leaf text without reading embedded transactions", () => {
    const item = "<STMTTRN><DTPOSTED>20261005<TRNAMT>5<NAME>A & B</STMTTRN>";
    const xml = statement(`${item}<!--${item}--><![CDATA[${item}]]>`).replace(
      "</CURDEF>",
      ""
    );
    expect(parseOfxStatement(xml).lines.map((line) => line.memo)).toEqual([
      "A & B"
    ]);
  });

  it("refuses a repeated bank ID with a different value date", () => {
    const entry = (date: string) =>
      `<STMTTRN><DTPOSTED>20261005<TRNAMT>5<FITID>42<DTUSER>${date}</STMTTRN>`;
    expect(() =>
      parseOfxStatement("<CURDEF>USD" + entry("20261006") + entry("20261007"))
    ).toThrow(/conflict/i);
  });

  it("refuses a truncated transaction after a complete one", () => {
    expect(() =>
      parseOfxStatement(
        "<CURDEF>USD<STMTTRN><DTPOSTED>20261005<TRNAMT>5</STMTTRN><STMTTRN><TRNAMT>500"
      )
    ).toThrow(/incomplete/i);
  });

  it("does not import a foreign amount or balance as the statement currency", () => {
    const result = parseOfxStatement(
      "<CURDEF>USD<STMTTRN><DTPOSTED>20261005<TRNAMT>EUR 100</STMTTRN>"
    );
    expect(result.lines).toEqual([]);
    expect(result.warnings).toHaveLength(1);
    expect(() =>
      parseOfxStatement("<CURDEF>USD<LEDGERBAL><BALAMT>EUR 100</LEDGERBAL>")
    ).toThrow(/balance/i);
  });

  it("routes explicit OFX corrections to review instead of importing replacements as new transactions", () => {
    expect(() =>
      parseOfxStatement(
        "<STMTRS><CURDEF>USD<STMTTRN><DTPOSTED>20261005<TRNAMT>100<FITID>43<CORRECTFITID>42<CORRECTACTION>REPLACE</STMTTRN></STMTRS>"
      )
    ).toThrow(/correction/i);
  });

  it("keeps the full bank amount and ledger balance in a three-decimal currency", () => {
    const statement = parseOfxStatement(
      "<STMTRS><CURDEF>KWD<STMTTRN><DTPOSTED>20261005<TRNAMT>1.234<FITID>43</STMTTRN><LEDGERBAL><BALAMT>101.234</LEDGERBAL></STMTRS>"
    );
    expect(statement.lines[0]?.amount).toBe(1.234);
    expect(statement.closingBalance).toBe(101.234);
  });

  it("refuses conflicting amounts under one transaction ID and collapses an identical replay", () => {
    const entry = (amount: number) =>
      `<STMTTRN><DTPOSTED>20261005<TRNAMT>${amount}<FITID>42</STMTTRN>`;
    const parse = (amount: number) =>
      parseOfxStatement(
        `<STMTRS><CURDEF>USD<BANKTRANLIST>${entry(5)}${entry(amount)}</BANKTRANLIST></STMTRS>`
      );
    expect(() => parse(50)).toThrow(/conflict/i);
    expect(parse(5).lines.map((line) => line.amount)).toEqual([5]);
  });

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
  const credit = (amount: number) =>
    `<Ntry><Amt Ccy="USD">${amount}</Amt><CdtDbtInd>CRDT</CdtDbtInd><BookgDt><Dt>2026-10-05</Dt></BookgDt></Ntry>`;

  it("refuses booked balances that no longer tie after removing a replay", () => {
    const item = credit(10).replace("</Ntry>", "<NtryRef>001</NtryRef></Ntry>");
    const balance = (code: string, amount: number) =>
      `<Bal><Cd>${code}</Cd><Amt Ccy="USD">${amount}</Amt><CdtDbtInd>CRDT</CdtDbtInd></Bal>`;
    expect(() =>
      parseCamt053Statement(
        balance("OPBD", 100) + item + item + balance("CLBD", 120)
      )
    ).toThrow(/balance/i);
  });

  it("counts only real camt.053 entries before deduplication", () => {
    const item = credit(5).replace(
      "</Ntry>",
      "<NtryRef>0001</NtryRef><NtryDtls><TxDtls/><TxDtls/></NtryDtls></Ntry>"
    );
    const parse = (count: number) =>
      parseCamt053Statement(
        `<Stmt><TxsSummry><TtlNtries><NbOfNtries>${count}</NbOfNtries></TtlNtries></TxsSummry>${item}<!--${credit(100)}-->${item}<![CDATA[${credit(200)}]]></Stmt>`
      );
    expect(parse(2).lines.map((line) => line.externalId)).toEqual(["0001"]);
    expect(() => parse(1)).toThrow(/count/i);
  });

  it("rejects an incomplete camt.053 page", () => {
    expect(() =>
      parseCamt053Statement(
        `<Stmt><StmtPgntn><PgNb>1</PgNb><LastPgInd>false</LastPgInd></StmtPgntn>${credit(5)}</Stmt>`
      )
    ).toThrow(/page/i);
  });

  it("rejects a second entry from an unrelated XML namespace", () => {
    expect(() =>
      parseCamt053Statement(
        `<Stmt>${credit(5)}${credit(100).replace("<Ntry>", '<Ntry xmlns="urn:other">')}</Stmt>`
      )
    ).toThrow();
  });

  it("refuses a truncated entry after a complete one", () => {
    expect(() =>
      parseCamt053Statement(
        '<Ntry><Amt Ccy="USD">5</Amt><CdtDbtInd>CRDT</CdtDbtInd><BookgDt><Dt>2026-10-05</Dt></BookgDt></Ntry><ns:Ntry><ns:Amt>'
      )
    ).toThrow(/incomplete/i);
  });

  it("does not import a foreign amount or balance as the statement currency", () => {
    const amount = '<Amt Ccy="USD">EUR 100</Amt><CdtDbtInd>CRDT</CdtDbtInd>';
    const result = parseCamt053Statement(
      `<Ntry>${amount}<BookgDt><Dt>2026-10-05</Dt></BookgDt></Ntry>`
    );
    expect(result.lines).toEqual([]);
    expect(result.warnings).toHaveLength(1);
    expect(() =>
      parseCamt053Statement(`<Bal><Cd>CLBD</Cd>${amount}</Bal>`)
    ).toThrow(/balance/i);
  });

  it.each([
    "PDNG",
    "<ns:Cd>PDNG</ns:Cd>",
    "<Cd>INFO</Cd>",
    "<Prtry>pending</Prtry>"
  ])("refuses entries with non-booked status %s", (status) => {
    const entry = (code: string) =>
      `<Ntry><Amt Ccy="EUR">12</Amt><CdtDbtInd>CRDT</CdtDbtInd><ns:Sts>${code}</ns:Sts><BookgDt><Dt>2026-10-01</Dt></BookgDt></Ntry>`;
    const booked = entry("BOOK") + entry("<Cd>BOOK</Cd>");
    expect(parseCamt053Statement(booked).lines).toHaveLength(2);
    expect(() => parseCamt053Statement(booked + entry(status))).toThrow(
      /booked/i
    );
  });

  it("uses the closing booked balance even when the available balance follows", () => {
    const balance = (code: string, value: number) =>
      `<Bal><Cd>${code}</Cd><Amt Ccy="EUR">${value}</Amt><CdtDbtInd>CRDT</CdtDbtInd></Bal>`;
    const available = balance("CLAV", 90);
    expect(
      parseCamt053Statement(balance("CLBD", 150) + available).closingBalance
    ).toBe(150);
    expect(parseCamt053Statement(available).closingBalance).toBeNull();
  });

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
  const bai2 = [
    "01,BANK,CORP,261031,0800,1,,,2/",
    "02,CORP,BANK,1,261031,0800,USD,2/",
    "03,123456789,USD,010,5000000,,,015,5275000,,,/",
    "16,195,400000,0,BNKREF1,WIREIN-7,INCOMING WIRE/",
    "88,ORIG: ACME AEROSPACE INV 101/",
    "16,475,125000,0,BNKREF2,4012,CHECK PAID/",
    "49,10800000,5/",
    "98,10800000,1,7/",
    "99,10800000,1,9/"
  ];

  it.each([
    ["a missing check and all trailers", bai2.slice(0, 5)],
    ["an isolated group", bai2.slice(1, 6)],
    ["a missing file trailer", bai2.slice(0, -1)],
    [
      "a dropped continuation record",
      bai2.filter((line) => !line.startsWith("88,"))
    ],
    ["an altered control total", [...bai2.slice(0, -1), "99,999,1,9/"]],
    [
      "three matching but incorrect totals",
      bai2.map((line) => line.replace("10800000", "5275000"))
    ],
    [
      "a check inconsistent with booked balances",
      bai2.map((line) =>
        line.replace("125000", "120000").replace("10800000", "10795000")
      )
    ]
  ] as const)("refuses a BAI2 file with %s", (_, lines) => {
    expect(() => parseBai2Statement(lines.join("\n"))).toThrow(/BAI2|balance/i);
  });

  it("counts signed BAI2 summary amounts on continuations, excluding item counts and funds distributions", () => {
    const file = [
      ...bai2.slice(0, 2),
      "03,0010,USD,010,-8000,,,100,4000,1,D,2,0,1000,1,3000/",
      "88,015,-4000,,/",
      "16,195,4000,S,1000,1000,2000,A,B,WIRE/",
      "49,-4000,4/",
      "98,-4000,1,6/",
      "99,-4000,1,8/"
    ];
    expect(parseBai2Statement(file.join("\n"))).toMatchObject({
      openingBalance: -80,
      closingBalance: -40,
      lines: [{ amount: 40, externalId: "A" }]
    });
  });

  it.each([
    ["KWD", undefined, 1.234],
    ["JPY", undefined, 1234],
    ["USD", 3, 1.234]
  ] as const)(
    "uses configured or seeded %s decimals for a BAI2 integer",
    (currency, currencyDecimals, expected) => {
      const parsed = parseBai2Statement(
        [
          "01,BANK,CORP,261031,0800,1,,,2/",
          `02,CORP,BANK,1,261031,0800,${currency},2/`,
          `03,0010,${currency},/`,
          "16,195,1234,0,A,B,WIRE/",
          "49,1234,3/",
          "98,1234,1,5/",
          "99,1234,1,7/"
        ].join("\n"),
        { currencyDecimals }
      );
      expect(parsed.lines[0]?.amount).toBe(expected);
    }
  );

  it("distinguishes BAI2 checks with placeholder bank references on partial replays", () => {
    const parse = (...checks: string[]) =>
      parseBai2Statement(
        [
          "01,BANK,CORP,261031,0800,1,,,2/",
          "02,CORP,BANK,1,261031,0800,USD,2/",
          "03,123456789,USD,/",
          ...checks.map(
            (check) => `16,475,125000,0,NONREF,${check},CHECK PAID/`
          ),
          `49,${checks.length * 125000},${checks.length + 2}/`,
          `98,${checks.length * 125000},1,${checks.length + 4}/`,
          `99,${checks.length * 125000},1,${checks.length + 6}/`
        ].join("\n")
      ).lines;
    const lines = parse("4012", "4013");
    expect(lines.map((line) => line.externalId)).toEqual([null, null]);
    expect(lines[0]!.externalLineHash).not.toBe(lines[1]!.externalLineHash);
    expect(parse("4013")).toEqual([lines[1]]);
  });

  it("parses BAI2 summary balances, credit/debit type codes, implied decimals, and 88 continuations", () => {
    const parsed = parseBai2Statement(bai2.join("\n"));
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
  it("rejects a missing debit when the booked balances disagree", () => {
    expect(() =>
      parseMt940Statement(
        ":60F:C260101EUR100,00\n:61:260105C10,00NTRFREF\n:62F:C260131EUR105,00"
      )
    ).toThrow(/balance/i);
  });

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
