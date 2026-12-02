// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { faker } from "@carbon/testing/helpers";
import {
  formatAddress,
  formatAddressLines,
  formatCityStatePostalCode
} from "@carbon/utils/address";
import {
  DateFormatter,
  getLocalTimeZone,
  parseDate,
  today
} from "@internationalized/date";

/** A date in the coming months. */
export const laterDate = () => inDays(faker.number.int({ min: 7, max: 90 }));

/** The demo company's time zone: its today, not this machine's, is the day
 *  the app counts lead times, periods and due dates from. */
const COMPANY_TIME_ZONE = "America/Chicago";

/** The day this many days from the company's today. */
export const inDays = (days: number) =>
  today(COMPANY_TIME_ZONE).add({ days }).toString();

/** An address in the United States, which the demo company's rules ask for. */
export const address = () => ({
  addressLine1: faker.location.streetAddress(),
  addressLine2: faker.location.secondaryAddress(),
  city: faker.location.city(),
  stateProvince: faker.location.state({ abbreviated: true }),
  postalCode: faker.location.zipCode("#####"),
  countryCode: "United States"
});

type Address = Record<
  "addressLine1" | "addressLine2" | "city" | "stateProvince",
  string | null
>;

/** A location as pickers list it: its address, then its name. */
export const listedLocation = (name: string, at: Address) =>
  `${formatAddress(at.addressLine1, at.addressLine2, at.city, at.stateProvince)} (${name})`;

/** Spaced as the phone field shows it. */
const phone = () => faker.helpers.fromRegExp("+1 [2-9]0[2-9] 555 01[0-9]{2}");

/** A website on a domain nobody owns. */
export const website = () =>
  `https://${faker.internet.domainWord()}.example.com`;

/** A person at a customer or supplier, with an email nobody owns. */
export function person() {
  const firstName = faker.person.firstName();
  const lastName = faker.person.lastName();
  return {
    email: faker.internet.exampleEmail({ firstName, lastName }),
    firstName,
    lastName,
    title: faker.person.jobTitle(),
    mobilePhone: phone(),
    homePhone: phone(),
    workPhone: phone(),
    notes: faker.lorem.sentence()
  };
}

/** An address as a location list writes it, line by line. */
export const addressLines = (at: ReturnType<typeof address>) => [
  formatAddressLines(at.addressLine1, at.addressLine2),
  formatCityStatePostalCode(at.city, at.stateProvince, at.postalCode),
  at.countryCode
];

/** An amount as the app writes it: "$1,500.00". */
export const usd = (amount: number) =>
  new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD"
  }).format(amount);

/** The month a date is in, as the app writes it: "Dec 2026". */
export const monthOf = (date: string) =>
  new DateFormatter("en-US", { month: "short", year: "numeric" }).format(
    parseDate(date).toDate(getLocalTimeZone())
  );

const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec"
];

/** The first day of the month of a date as the app writes it: "Nov 30, 2026"
 *  is 2026-11-01. */
export function monthStart(written: string) {
  const [, month, year] = /^(\w{3}) \d{1,2}, (\d{4})$/.exec(written) ?? [];
  const number = MONTHS.indexOf(month ?? "") + 1;
  if (!number || !year) throw new Error(`"${written}" is not a date`);
  return `${year}-${String(number).padStart(2, "0")}-01`;
}
