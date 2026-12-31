// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { getCarbonServiceRole } from "@carbon/auth/client.server";
import type { Database } from "@carbon/database";
import { salesOrderStatus } from "@carbon/database/lifecycle";
import {
  getCarbonOrderStatus,
  getCustomerIdAndContactId,
  getCustomerLocationIds,
  getEmployeeAndSalesPersonId,
  getOrderLocationId,
  finishedImportOf,
  getPaperlessParts,
  insertOrderLines,
  insertQuoteLines,
  mapImportedDocument,
  markImportFinished,
  OrderSchema,
  removeImportedDocument
} from "@carbon/ee/paperless-parts";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { inngest } from "../../client";

const payloadSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("quote.created"),
    created: z.string(),
    object: z.string(),
    data: z.any()
  }),
  z.object({
    type: z.literal("quote.status_changed"),
    created: z.string(),
    object: z.string(),
    data: z.any()
  }),
  z.object({
    type: z.literal("quote.sent"),
    created: z.string(),
    object: z.string(),
    data: z.object({
      uuid: z.string(),
      number: z.number(),
      status: z.string(),
      created: z.string(),
      expired: z.boolean(),
      due_date: z.string().nullable(),
      erp_code: z.string().nullable(),
      metadata: z.object({}),
      priority: z.number().nullable(),
      tax_rate: z.string().nullable(),
      estimator: z.string().nullable(),
      sent_date: z.string(),
      contact_id: z.number(),
      rfq_number: z.string().nullable(),
      quote_items: z.array(z.string()),
      quote_notes: z.string().nullable(),
      salesperson: z.string().nullable(),
      expired_date: z.string().nullable(),
      private_notes: z.string().nullable(),
      revision_number: z.number().nullable(),
      supporting_files: z.array(z.string()),
      export_controlled: z.boolean(),
      send_from_facility: z.string(),
      request_for_quote_id: z.union([z.string(), z.number()]).nullable(),
      digital_last_viewed_on: z.string().nullable(),
      manual_rfq_received_date: z.string().nullable(),
      authenticated_pdf_quote_url: z.string().nullable()
    })
  }),
  z.object({
    type: z.literal("order.created"),
    created: z.string(),
    object: z.string(),
    data: z.object({
      uuid: z.string(),
      status: z.string(),
      number: z.number().optional()
    })
  }),
  z.object({
    type: z.literal("order.status_changed"),
    created: z.string(),
    object: z.string(),
    data: z.any()
  }),
  z.object({
    type: z.literal("integration_action.requested"),
    created: z.string(),
    object: z.string(),
    data: z.any()
  }),
  z.object({
    type: z.literal("integration.turned_on"),
    created: z.string(),
    object: z.string(),
    data: z.any()
  }),
  z.object({
    type: z.literal("integration.turned_off"),
    created: z.string(),
    object: z.string(),
    data: z.any()
  })
]);

const paperlessPartsSchema = z.object({
  apiKey: z.string(),
  companyId: z.string(),
  payload: payloadSchema
});

const integrationSchema = z.object({
  methodType: z.enum(["Purchase to Order", "Pull from Inventory"]).optional(),
  trackingType: z.enum(["Inventory", "Non-Inventory", "Batch"]).optional(),
  usePaperlessOrderNumber: z.boolean().optional(),
  billOfProcessBlackList: z.array(z.string()).optional()
});

export const paperlessPartsFunction = inngest.createFunction(
  {
    id: "paperless-parts",
    retries: 1,
    // One import per company at a time: two imports of the same new part
    // would otherwise share a half-made item, and one's rollback would delete
    // it from under the other's lines. removeCreatedPart in
    // @carbon/ee/paperless-parts relies on this key.
    concurrency: { key: "event.data.companyId", limit: 1 },
    triggers: { event: "carbon/paperless-parts" }
  },
  async ({ event, step, logger }) => {
    const payload = paperlessPartsSchema.parse(event.data);
    // Every read and write is in this one step: the function body re-runs
    // after each step, and a step's result is replayed instead.
    return step.run("import-paperless-event", async () => {
      let result: { success: boolean; message: string };

      logger.info("Paperless Parts webhook received", {
        type: payload.payload.type,
        payload
      });

      const carbon = getCarbonServiceRole();

      /**
       * Logs why the import stopped and removes the quote or sales order it was
       * filling. A failed removal is reported, not thrown: a retry would find
       * the document's mapping and report "already exists" over it.
       */
      const abandon = async (
        table: "quote" | "salesOrder",
        id: string,
        message: string,
        error: unknown
      ): Promise<{ success: false; message: string }> => {
        logger.error("Paperless Parts import stopped: {message}", {
          message,
          error
        });
        try {
          await removeImportedDocument(carbon, {
            table,
            id,
            companyId: payload.companyId
          });
        } catch (removeError) {
          logger.error("Failed to remove the {table} the import left", {
            table,
            error: removeError
          });
          return {
            success: false,
            message: `${message}; removing the ${table} also failed: ${errorMessage(removeError)}`
          };
        }
        return { success: false, message };
      };
      const paperless = await getPaperlessParts(payload.apiKey);

      const [company, integration] = await Promise.all([
        carbon.from("company").select("*").eq("id", payload.companyId).single(),
        carbon
          .from("companyIntegration")
          .select("*")
          .eq("companyId", payload.companyId)
          .eq("id", "paperless-parts")
          .single()
      ]);

      if (company.error || !company.data) {
        throw new Error("Failed to fetch company from Carbon");
      }

      if (integration.error || !integration.data) {
        throw new Error("Failed to fetch integration from Carbon");
      }

      const integrationData = integrationSchema.safeParse(
        integration.data.metadata
      );
      let usePaperlessOrderNumber = false;
      let methodType: "Purchase to Order" | "Pull from Inventory" =
        "Pull from Inventory";
      let trackingType: "Inventory" | "Non-Inventory" | "Batch" = "Inventory";
      let billOfProcessBlackList: string[] = [];
      if (integrationData.success) {
        methodType = integrationData.data.methodType ?? "Pull from Inventory";
        trackingType = integrationData.data.trackingType ?? "Inventory";
        if (integrationData.data.usePaperlessOrderNumber) {
          usePaperlessOrderNumber = true;
        }
        if (integrationData.data.billOfProcessBlackList) {
          billOfProcessBlackList = integrationData.data.billOfProcessBlackList;
        }
      }

      switch (payload.payload.type) {
        case "quote.created":
          logger.info(`Processing quote created event`);
          result = {
            success: true,
            message: "Quote created event processed successfully"
          };
          break;
        case "quote.status_changed":
          logger.info(`Processing quote status changed event`);
          result = {
            success: true,
            message: "Quote status changed event processed successfully"
          };
          break;
        case "quote.sent":
          logger.info(`Processing quote sent event`);
          const quotePayload = payload.payload.data;

          const ppQuoteNumber = quotePayload.number;
          const ppQuoteRevisionNumber = quotePayload.revision_number;

          const ppQuote = await paperless.quotes.quoteDetails(
            ppQuoteNumber,
            ppQuoteRevisionNumber
              ? { revision: ppQuoteRevisionNumber }
              : undefined
          );

          if (ppQuote.error || !ppQuote.data) {
            throw new Error(
              "Failed to fetch quote details from Paperless Parts"
            );
          }

          if (!ppQuote.data.contact) {
            // This should never happen based on the validation rules in Paperless Parts
            throw new Error(
              "Quote contact not found in Paperless Parts - cannot create Carbon Quote"
            );
          }

          // Check if quote already exists via the mapping table
          // Only a finished import counts: an unfinished one's leftovers are
          // removed, and the quote is imported again.
          const existingQuoteId = await finishedImportOf(carbon, {
            table: "quote",
            externalId: quotePayload.uuid,
            companyId: payload.companyId
          });

          if (existingQuoteId) {
            logger.info("Quote already exists", { quoteId: existingQuoteId });
            result = {
              success: true,
              message: "Quote already exists"
            };
            break;
          }

          const [
            {
              customerId: quoteCustomerId,
              customerContactId: quoteCustomerContactId
            },
            { createdBy: quoteCreatedBy },
            quoteLocationId
          ] = await Promise.all([
            getCustomerIdAndContactId(carbon, paperless, {
              company: company.data,
              contact: ppQuote.data.contact
            }),
            getEmployeeAndSalesPersonId(carbon, {
              company: company.data,
              estimator: ppQuote.data.estimator,
              salesPerson: ppQuote.data.salesperson
            }),
            getOrderLocationId(carbon, {
              company: company.data,
              sendFrom: (ppQuote.data as any).send_from_facility
            })
          ]);

          if (!quoteCustomerId) {
            throw new Error("Failed to get customer ID");
          }
          if (!quoteCustomerContactId) {
            throw new Error("Failed to get customer contact ID");
          }

          let quoteReadableId: string;
          if (usePaperlessOrderNumber) {
            quoteReadableId = ppQuote.data.number!.toString();
          } else {
            const nextSequence = await getNextSequence(
              carbon,
              "quote",
              payload.companyId
            );

            if (!nextSequence.data) {
              throw new Error("Failed to get next sequence number for quote");
            }

            quoteReadableId = nextSequence.data;
          }

          // Create a quote object from the Paperless Parts data
          const quote: Database["public"]["Tables"]["quote"]["Insert"] = {
            companyId: payload.companyId,
            customerId: quoteCustomerId,
            customerContactId: quoteCustomerContactId,
            quoteId: quoteReadableId,
            locationId: quoteLocationId,
            status: "Draft" as const,
            currencyCode: company.data.baseCurrencyCode,
            createdBy: quoteCreatedBy,
            exchangeRate: 1 as number | undefined,
            exchangeRateUpdatedAt: undefined as string | undefined,
            expirationDate: undefined as string | undefined,
            revisionId: ppQuoteRevisionNumber ?? 0
          };

          const [
            quoteCustomerPayment,
            quoteCustomerShipping,
            quoteOpportunity
          ] = await Promise.all([
            getCustomerPayment(carbon, quote.customerId),
            getCustomerShipping(carbon, quote.customerId),
            carbon
              .from("opportunity")
              .insert([
                {
                  companyId: quote.companyId,
                  customerId: quote.customerId
                }
              ])
              .select("id")
              .single()
          ]);

          if (quoteCustomerPayment.error || quoteCustomerShipping.error) {
            logger.error(
              "Failed to read the customer's payment or shipping terms",
              {
                error: quoteCustomerPayment.error ?? quoteCustomerShipping.error
              }
            );
            result = {
              success: false,
              message: "Failed to read the customer's payment or shipping terms"
            };
            break;
          }

          const {
            paymentTermId: quotePaymentTermId,
            invoiceCustomerId: quoteInvoiceCustomerId,
            invoiceCustomerContactId: quoteInvoiceCustomerContactId,
            invoiceCustomerLocationId: quoteInvoiceCustomerLocationId
          } = quoteCustomerPayment.data;

          const {
            shippingMethodId: quoteShippingMethodId,
            shippingTermId: quoteShippingTermId
          } = quoteCustomerShipping.data;

          if (quote.currencyCode) {
            const exchangeRate = await carbon.rpc("get_exchange_rate", {
              p_company_id: payload.companyId,
              p_currency_code: quote.currencyCode
            });
            if (exchangeRate.error) {
              logger.warn(
                "Failed to resolve exchange rate for imported quote, keeping default",
                {
                  currencyCode: quote.currencyCode,
                  error: exchangeRate.error
                }
              );
            } else if (exchangeRate.data !== null) {
              quote.exchangeRate = exchangeRate.data;
              quote.exchangeRateUpdatedAt = new Date().toISOString();
            }
          } else {
            quote.exchangeRate = 1;
            quote.exchangeRateUpdatedAt = new Date().toISOString();
          }

          const insert = await carbon
            .from("quote")
            .insert([
              {
                ...quote,
                opportunityId: quoteOpportunity.data?.id
              }
            ])
            .select("id, quoteId");
          const quoteId = insert.data?.[0]?.id;
          if (insert.error || !quoteId) {
            logger.error("Failed to create the quote", { error: insert.error });
            result = { success: false, message: "Failed to create the quote" };
            break;
          }

          // Mapped before the lines, marked started: a replay then neither
          // imports a second copy nor takes this one for finished.
          try {
            await mapImportedDocument(carbon, {
              table: "quote",
              id: quoteId,
              externalId: quotePayload.uuid,
              companyId: payload.companyId
            });
          } catch (error) {
            result = await abandon(
              "quote",
              quoteId,
              errorMessage(error),
              error
            );
            break;
          }

          const [quoteShipment, quotePayment, quoteExternalLink] =
            await Promise.all([
              carbon.from("quoteShipment").insert([
                {
                  id: quoteId,
                  locationId: quoteLocationId,
                  shippingMethodId: quoteShippingMethodId,
                  shippingTermId: quoteShippingTermId,
                  companyId: quote.companyId
                }
              ]),
              carbon.from("quotePayment").insert([
                {
                  id: quoteId,
                  invoiceCustomerId: quoteInvoiceCustomerId,
                  invoiceCustomerContactId: quoteInvoiceCustomerContactId,
                  invoiceCustomerLocationId: quoteInvoiceCustomerLocationId,
                  paymentTermId: quotePaymentTermId,
                  companyId: quote.companyId
                }
              ]),
              upsertExternalLink(carbon, {
                documentType: "Quote" as const,
                documentId: quoteId,
                customerId: quote.customerId,
                expiresAt: quote.expirationDate ?? undefined,
                companyId: quote.companyId
              })
            ]);

          const quoteRowFailure = (
            [
              ["shipment", quoteShipment],
              ["payment", quotePayment],
              ["opportunity", quoteOpportunity]
            ] as const
          ).find(([, row]) => row.error);
          if (quoteRowFailure) {
            const [row, { error }] = quoteRowFailure;
            result = await abandon(
              "quote",
              quoteId,
              `Failed to create the quote's ${row}`,
              error
            );
            break;
          }
          if (quoteExternalLink.data) {
            await carbon
              .from("quote")
              .update({ externalLinkId: quoteExternalLink.data.id })
              .eq("id", quoteId);
          }

          // Insert quote lines from Paperless Parts quote items
          try {
            await insertQuoteLines(carbon, {
              quoteId,
              opportunityId: quoteOpportunity.data?.id,
              locationId: quoteLocationId,
              companyId: payload.companyId,
              createdBy: quoteCreatedBy,
              quoteItems: ppQuote.data.quote_items ?? [],
              defaultMethodType: methodType,
              defaultTrackingType: trackingType,
              billOfProcessBlackList
            });
            await markImportFinished(carbon, {
              table: "quote",
              id: quoteId,
              companyId: payload.companyId
            });
            logger.info("Quote lines successfully created");
          } catch (error) {
            result = await abandon(
              "quote",
              quoteId,
              `Failed to insert quote lines: ${errorMessage(error)}`,
              error
            );
            break;
          }

          logger.info("New Carbon quote created from Paperless Parts");

          result = {
            success: true,
            message: "Quote sent event processed successfully"
          };
          break;
        case "order.status_changed":
        case "order.created":
          logger.info(`Processing order created event`);

          const orderPayload = payload.payload.data;
          const orderNumber = orderPayload.number;

          if (!orderNumber) {
            throw new Error("Order number is required");
          }

          const order = await paperless.orders.orderDetails(orderNumber);

          if (order.error || !order.data) {
            throw new Error(
              "Failed to fetch order details from Paperless Parts"
            );
          }

          const orderData = OrderSchema.parse(order.data);

          // Check if order already exists via the mapping table
          // Only a finished import counts: an unfinished one's leftovers are
          // removed, and the order is imported again.
          const existingSalesOrderId = await finishedImportOf(carbon, {
            table: "salesOrder",
            externalId: orderPayload.uuid,
            companyId: payload.companyId
          });

          if (existingSalesOrderId) {
            logger.info("Order already exists", {
              salesOrderId: existingSalesOrderId
            });

            const status = getCarbonOrderStatus(orderData.status);

            // A move the lifecycle refuses (reopening a Closed order) leaves
            // Carbon's status as it is.
            const update = await carbon
              .from("salesOrder")
              .update({ status })
              .eq("id", existingSalesOrderId)
              .eq("companyId", payload.companyId)
              .in("status", salesOrderStatus.from(status));

            if (update.error) {
              logger.error("Failed to update sales order", {
                error: update.error
              });
              result = {
                success: false,
                message: "Failed to update sales order"
              };
              break;
            }

            result = {
              success: true,
              message: "Order already exists"
            };
            break;
          }

          const [
            {
              customerId: orderCustomerId,
              customerContactId: orderCustomerContactId
            },
            { createdBy: orderCreatedBy, salesPersonId: orderSalesPersonId },
            orderLocationId
          ] = await Promise.all([
            getCustomerIdAndContactId(carbon, paperless, {
              company: company.data,
              contact: orderData.contact!
            }),
            getEmployeeAndSalesPersonId(carbon, {
              company: company.data,
              estimator: orderData.estimator!,
              salesPerson: orderData.sales_person!
            }),
            getOrderLocationId(carbon, {
              company: company.data,
              sendFrom: orderData.send_from_facility as any
            })
          ]);

          if (!orderCustomerId) {
            throw new Error("Failed to get customer ID");
          }
          if (!orderCustomerContactId) {
            throw new Error("Failed to get customer contact ID");
          }

          const {
            shipmentLocationId: orderShipmentLocationId,
            invoiceLocationId: orderInvoiceLocationId
          } = await getCustomerLocationIds(carbon, {
            company: company.data,
            customerId: orderCustomerId,
            billingInfo: orderData.billing_info ?? undefined,
            shippingInfo: orderData.shipping_info ?? undefined
          });

          const [
            orderCustomerPayment,
            orderCustomerShipping,
            orderOpportunity
          ] = await Promise.all([
            getCustomerPayment(carbon, orderCustomerId),
            getCustomerShipping(carbon, orderCustomerId),
            carbon
              .from("opportunity")
              .insert([
                {
                  customerId: orderCustomerId,
                  companyId: payload.companyId
                }
              ])
              .select("id")
              .single()
          ]);

          let salesOrderReadableId: string;
          if (usePaperlessOrderNumber) {
            salesOrderReadableId = orderNumber.toString();
          } else {
            const nextSequence = await getNextSequence(
              carbon,
              "salesOrder",
              payload.companyId
            );
            if (nextSequence.error) {
              throw new Error("Failed to get sequence");
            }
            salesOrderReadableId = nextSequence.data;
          }
          if (orderCustomerPayment.error) {
            throw new Error("Failed to get customer payment");
          }
          if (orderCustomerShipping.error) {
            throw new Error("Failed to get customer shipping");
          }

          const {
            paymentTermId: orderPaymentTermId,
            invoiceCustomerId: orderInvoiceCustomerId,
            invoiceCustomerContactId: orderInvoiceCustomerContactId,
            invoiceCustomerLocationId: orderInvoiceCustomerLocationId
          } = orderCustomerPayment.data;

          const {
            shippingMethodId: orderShippingMethodId,
            shippingTermId: orderShippingTermId
          } = orderCustomerShipping.data;
          if (orderOpportunity.error) {
            throw new Error("Failed to create opportunity");
          }

          const salesOrderInsert = await carbon
            .from("salesOrder")
            .insert([
              {
                salesOrderId: salesOrderReadableId,
                companyId: payload.companyId,
                createdBy: orderCreatedBy,
                currencyCode: company.data?.baseCurrencyCode,
                customerId: orderCustomerId,
                customerContactId: orderCustomerContactId,
                customerLocationId: orderShipmentLocationId,
                customerReference:
                  orderData.payment_details?.purchase_order_number ?? "",
                locationId: orderLocationId,
                opportunityId: orderOpportunity.data?.id,
                orderDate: new Date(orderData.created ?? "").toISOString(),
                salesPersonId: orderSalesPersonId,
                status: getCarbonOrderStatus(orderData.status),
                internalNotes: orderData.private_notes
                  ? {
                      type: "doc",
                      content: [
                        {
                          type: "paragraph",
                          content: [
                            { type: "text", text: orderData.private_notes }
                          ]
                        }
                      ]
                    }
                  : null
              }
            ])
            .select("id, salesOrderId");

          if (salesOrderInsert.error) {
            logger.error("Failed to create sales order", {
              error: salesOrderInsert.error
            });
            result = {
              success: false,
              message: "Failed to create sales order"
            };
            break;
          }
          const salesOrderId = salesOrderInsert.data?.[0]?.id;
          if (!salesOrderId) {
            logger.error("Failed to get sales order ID");
            result = {
              success: false,
              message: "Failed to get sales order ID"
            };
            break;
          }

          // Mapped before the lines, marked started: a replay then neither
          // imports a second copy nor takes this one for finished.
          try {
            await mapImportedDocument(carbon, {
              table: "salesOrder",
              id: salesOrderId,
              // The id the replay check reads (finishedImportOf above).
              externalId: orderPayload.uuid,
              companyId: payload.companyId
            });
          } catch (error) {
            result = await abandon(
              "salesOrder",
              salesOrderId,
              errorMessage(error),
              error
            );
            break;
          }

          const [orderShipment, orderPayment] = await Promise.all([
            carbon.from("salesOrderShipment").insert([
              {
                id: salesOrderId,
                locationId: orderLocationId,
                customerId: orderCustomerId,
                shippingCost: parseFloat(
                  orderData.payment_details?.shipping_cost ?? "0"
                ),
                customerLocationId: orderShipmentLocationId,
                shippingMethodId: orderShippingMethodId,
                shippingTermId: orderShippingTermId,
                companyId: payload.companyId
              }
            ]),
            carbon.from("salesOrderPayment").insert([
              {
                id: salesOrderId,
                invoiceCustomerId: orderInvoiceCustomerId,
                invoiceCustomerContactId: orderInvoiceCustomerContactId,
                invoiceCustomerLocationId:
                  orderInvoiceCustomerId === orderCustomerId
                    ? (orderInvoiceLocationId ?? orderInvoiceCustomerLocationId)
                    : orderInvoiceCustomerLocationId,
                paymentTermId: orderPaymentTermId,
                companyId: payload.companyId
              }
            ])
          ]);

          const orderRowFailure = (
            [
              ["shipment", orderShipment],
              ["payment", orderPayment]
            ] as const
          ).find(([, row]) => row.error);
          if (orderRowFailure) {
            const [row, { error }] = orderRowFailure;
            result = await abandon(
              "salesOrder",
              salesOrderId,
              `Failed to create the sales order's ${row}`,
              error
            );
            break;
          }

          // Insert order lines after successful sales order creation
          try {
            await insertOrderLines(carbon, {
              salesOrderId: salesOrderId,
              opportunityId: orderOpportunity.data?.id,
              locationId: orderLocationId!,
              companyId: payload.companyId,
              createdBy: orderCreatedBy,
              orderItems: orderData.order_items || [],
              defaultMethodType: methodType,
              defaultTrackingType: trackingType,
              billOfProcessBlackList
            });
            await markImportFinished(carbon, {
              table: "salesOrder",
              id: salesOrderId,
              companyId: payload.companyId
            });
            logger.info("Order lines successfully created");
          } catch (error) {
            result = await abandon(
              "salesOrder",
              salesOrderId,
              `Failed to insert order lines: ${errorMessage(error)}`,
              error
            );
            break;
          }

          logger.info("New Carbon sales order created from Paperless Parts");

          result = {
            success: true,
            message: "Order created event processed successfully"
          };
          break;
        case "integration_action.requested":
          logger.info(`Processing integration action requested event`);
          result = {
            success: true,
            message: "Integration action requested event processed successfully"
          };
          break;
        case "integration.turned_on":
          logger.info(`Processing integration turned on event`);
          result = {
            success: true,
            message: "Integration turned on event processed successfully"
          };
          break;
        case "integration.turned_off":
          logger.info(`Processing integration turned off event`);
          result = {
            success: true,
            message: "Integration turned off event processed successfully"
          };
          break;
        default:
          logger.error("Unsupported event type: {payload}", {
            payload: payload.payload
          });
          result = {
            success: false,
            message: `Unsupported event type`
          };
          break;
      }

      if (result.success) {
        logger.info("Processed the {payloadType} event", {
          payloadType: payload.payload.type
        });
      } else {
        logger.error("Failed to process {payloadType} event: {resultMessage}", {
          payloadType: payload.payload.type,
          resultMessage: result.message
        });
      }

      return result;
    });
  }
);

async function getNextSequence(
  client: SupabaseClient<Database>,
  table: string,
  companyId: string
) {
  return client.rpc("get_next_sequence", {
    sequence_name: table,
    company_id: companyId
  });
}

async function getCustomerPayment(
  client: SupabaseClient<Database>,
  customerId: string
) {
  return client
    .from("customerPayment")
    .select("*")
    .eq("customerId", customerId)
    .single();
}

async function getCustomerShipping(
  client: SupabaseClient<Database>,
  customerId: string
) {
  return client
    .from("customerShipping")
    .select("*")
    .eq("customerId", customerId)
    .single();
}

const errorMessage = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

async function upsertExternalLink(
  client: SupabaseClient<Database>,
  externalLink: {
    documentType: "Quote" | "SupplierQuote" | "Customer";
    documentId: string;
    customerId: string;
    expiresAt?: string;
    companyId: string;
  }
) {
  return client
    .from("externalLink")
    .insert({
      documentType: externalLink.documentType,
      documentId: externalLink.documentId,
      customerId: externalLink.customerId,
      expiresAt: externalLink.expiresAt,
      companyId: externalLink.companyId
    })
    .select("id")
    .single();
}
