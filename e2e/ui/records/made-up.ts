// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { faker, type RecordContext } from "@carbon/testing/helpers";
import { formatAddress } from "@carbon/utils/address";
import { getLocalTimeZone, today } from "@internationalized/date";

/** A date in the coming months. */
export const laterDate = () =>
  today(getLocalTimeZone())
    .add({ days: faker.number.int({ min: 7, max: 90 }) })
    .toString();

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

/** Spaced as the phone field shows and saves it. */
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

/** One of the company's own, by the name its picker lists: a supplier type, a
 *  work center. The company must have one. */
export async function oneOf(query: {
  execute(): Promise<{ name: string | null }[]>;
}) {
  const names = (await query.execute()).flatMap(({ name }) => name ?? []);
  // A picker trims what it lists, and some people's names end in a space.
  const listed = names.filter((name) => name === name.trim());
  return faker.helpers.arrayElement(listed.sort());
}

/** Someone who works at the company. */
export const employee = ({ db, company }: RecordContext) =>
  oneOf(
    db
      .selectFrom("employees")
      .where("active", "=", true)
      .where("companyId", "=", company.id)
      .select("name")
  );
