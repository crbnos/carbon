// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  Card,
  CardAction,
  CardContent,
  CardHeader,
  CardTitle,
  HStack,
  useDisclosure,
  EditIcon
} from "@carbon/react";
import { Trans } from "@lingui/react/macro";

import { Permissions } from "@carbon/database/access";
import { useCallback, useState } from "react";
import { IoMdAdd } from "react-icons/io";
import { LuTrash } from "react-icons/lu";
import { Outlet, useNavigate, useParams } from "react-router";
import { Contact, New } from "~/components";
import { ConfirmDelete } from "~/components/Modals";
import { usePermissions } from "~/hooks";
import type { CustomerContact } from "~/modules/sales/types";
import { path } from "~/utils/path";

type CustomerContactsProps = {
  contacts: CustomerContact[];
};

const CustomerContacts = ({ contacts }: CustomerContactsProps) => {
  const navigate = useNavigate();
  const { customerId } = useParams();
  if (!customerId) throw new Error("customerId not found");
  const permissions = usePermissions();
  const canEdit = permissions.has(Permissions.Sales.Customers.Create);
  const isEmpty = contacts === undefined || contacts?.length === 0;

  const deleteContactModal = useDisclosure();
  const [contact, setSelectedContact] = useState<CustomerContact | null>(null);

  const getActions = useCallback(
    (contact: CustomerContact) => {
      const actions = [];

      actions.push({
        label: permissions.has(Permissions.Sales.Customers.Edit)
          ? "Edit Contact"
          : "View Contact",
        icon: <EditIcon />,
        onClick: () => {
          navigate(contact.id);
        }
      });

      if (permissions.has(Permissions.Sales.Customers.Full)) {
        actions.push({
          label: "Delete Contact",
          destructive: true,
          icon: <LuTrash />,
          onClick: () => {
            setSelectedContact(contact);
            deleteContactModal.onOpen();
          }
        });
      }

      if (
        permissions.has(Permissions.Users.Accounts.Create) &&
        contact.user === null &&
        contact.contact.email
      ) {
        actions.push({
          label: "Create Account",
          icon: <IoMdAdd />,
          onClick: () => {
            navigate(
              `${path.to.newCustomerAccount}?id=${contact.id}&customer=${customerId}`
            );
          }
        });
      }

      return actions;
    },
    [permissions, deleteContactModal, navigate, customerId]
  );

  return (
    <>
      <Card>
        <HStack className="justify-between items-start">
          <CardHeader>
            <CardTitle>
              <Trans>Contacts</Trans>
            </CardTitle>
          </CardHeader>
          <CardAction>{canEdit && <New to="new" />}</CardAction>
        </HStack>
        <CardContent>
          {isEmpty ? (
            <div className="w-full my-8 text-center">
              <p className="text-muted-foreground text-sm">
                You haven’t created any contacts yet.
              </p>
            </div>
          ) : (
            <ul className="flex flex-col w-full gap-4">
              {contacts?.map((contact) => (
                <li key={contact.id}>
                  {contact.contact &&
                  !Array.isArray(contact.contact) &&
                  !Array.isArray(contact.user) ? (
                    <Contact
                      contact={contact.contact}
                      url={path.to.customerContact(customerId, contact.id!)}
                      user={contact.user}
                      actions={getActions(contact)}
                    />
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      {contact && contact.id && (
        <ConfirmDelete
          action={path.to.deleteCustomerContact(customerId, contact.id)}
          isOpen={deleteContactModal.isOpen}
          name={
            contact?.contact?.fullName ?? contact?.contact?.email ?? "Unknown"
          }
          text="Are you sure you want to delete this contact?"
          onCancel={deleteContactModal.onClose}
          onSubmit={deleteContactModal.onClose}
        />
      )}

      <Outlet />
    </>
  );
};

export default CustomerContacts;
