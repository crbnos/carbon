// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { getCarbonServiceRole } from "@carbon/auth/client.server";
import { isCarbonOwnedCompany } from "@carbon/auth/company.server";
import type { Database } from "@carbon/database";
import {
  CarbonEdition,
  getAppUrl,
  STRIPE_BYPASS_COMPANY_IDS,
  STRIPE_BYPASS_USER_IDS,
  STRIPE_SECRET_KEY
} from "@carbon/env";
import { redis } from "@carbon/kv";
import { trigger } from "@carbon/lib/trigger";
import { getLogger } from "@carbon/logger";
import { async } from "@carbon/utils/async";
import { companyPlanCacheKey, Edition, Plan } from "@carbon/utils/types";
import type { SupabaseClient } from "@supabase/supabase-js";
import { Stripe } from "stripe";
import { z } from "zod";
import { forwardToGtm } from "./gtm-events.server";

const log = getLogger("stripe");

export const stripe = STRIPE_SECRET_KEY
  ? new Stripe(STRIPE_SECRET_KEY, {
      // @ts-expect-error
      apiVersion: "2025-06-30.basil",
      typescript: true
    })
  : null;

const KvStripeCustomerSchema = z.object({
  subscriptionId: z.string(),
  status: z.union([
    z.literal("active"),
    z.literal("canceled"),
    z.literal("incomplete"),
    z.literal("incomplete_expired"),
    z.literal("past_due"),
    z.literal("paused"),
    z.literal("trialing"),
    z.literal("unpaid")
  ]),
  planId: z.string().nullish(),
  priceId: z.string(),
  currentPeriodStart: z.number(),
  currentPeriodEnd: z.number(),
  cancelAtPeriodEnd: z.boolean(),
  paymentMethod: z
    .object({
      brand: z.string().nullable(),
      last4: z.string().nullable()
    })
    .nullable()
});

const allowedEventTypes = [
  "checkout.session.completed",
  "checkout.session.async_payment_succeeded",
  "customer.subscription.created",
  "customer.subscription.updated",
  "customer.subscription.deleted",
  "customer.subscription.paused",
  "customer.subscription.resumed",
  "customer.subscription.pending_update_applied",
  "customer.subscription.pending_update_expired",
  "customer.subscription.trial_will_end",
  "invoice.sent",
  "invoice.paid",
  "invoice.payment_failed",
  "invoice.payment_action_required",
  "invoice.upcoming",
  "invoice.marked_uncollectible",
  "invoice.payment_succeeded",
  "payment_intent.succeeded",
  "payment_intent.payment_failed",
  "payment_intent.canceled"
] as const;
type AllowedEventType = (typeof allowedEventTypes)[number];

export async function createStripeCustomer({
  userId,
  companyId,
  email,
  name
}: {
  userId: string;
  companyId: string;
  email: string;
  name?: string | null;
}) {
  if (!stripe) {
    throw new Error("Stripe is not initialized");
  }

  try {
    const customer = await stripe.customers.create(
      {
        email,
        name: name ?? undefined,
        metadata: {
          userId,
          companyId
        }
      },
      {
        maxNetworkRetries: 3
      }
    );

    // Store the relation between companyId and stripeCustomerId in KV
    await redis.set(`stripe:company:${companyId}`, customer.id);

    return customer;
  } catch (error) {
    log.error("Error creating Stripe customer", { error });
    throw error;
  }
}

function getPlanById(client: SupabaseClient<Database>, planId: string) {
  return client.from("plan").select("*").eq("id", planId).single();
}

function getPlanByPriceId(client: SupabaseClient<Database>, priceId: string) {
  return client.from("plan").select("*").eq("stripePriceId", priceId).single();
}

export async function getStripeCustomerByCompanyId(
  companyId: string,
  userId: string
) {
  if (CarbonEdition !== Edition.Cloud) {
    return null;
  }

  if (STRIPE_BYPASS_COMPANY_IDS) {
    const bypassList = STRIPE_BYPASS_COMPANY_IDS.split(",").map((id: string) =>
      id.trim()
    );
    if (
      bypassList.includes(companyId) ||
      STRIPE_BYPASS_USER_IDS?.includes(userId)
    ) {
      // Return a mock customer object that satisfies the expected interface
      return {
        subscriptionId: "bypass-subscription",
        status: "active" as const,
        priceId: "bypass-price",
        planId: Plan.Partner,
        currentPeriodStart: Math.floor(Date.now() / 1000),
        currentPeriodEnd: Math.floor(Date.now() / 1000) + 365 * 24 * 60 * 60, // 1 year from now
        cancelAtPeriodEnd: false,
        paymentMethod: null
      };
    }
  }

  const customerId = await getStripeCustomerId(companyId);
  if (!customerId) {
    // Carbon-owned companies get Business-tier access without subscribing.
    if (await isCarbonOwnedCompany(companyId)) {
      return {
        subscriptionId: "carbon-owned-subscription",
        status: "active" as const,
        priceId: "carbon-owned-price",
        planId: Plan.Business,
        currentPeriodStart: Math.floor(Date.now() / 1000),
        currentPeriodEnd: Math.floor(Date.now() / 1000) + 365 * 24 * 60 * 60,
        cancelAtPeriodEnd: false,
        paymentMethod: null
      };
    }
    return null;
  }
  const customer = await getStripeCustomer(customerId, companyId);
  if (!customer || customer.status === "canceled") {
    return null;
  }

  return customer;
}

export async function getStripeCustomer(
  customerId: string,
  companyId?: string
) {
  if (CarbonEdition !== Edition.Cloud) {
    return null;
  }

  const cached = await redis.get(`stripe:customer:${customerId}`);
  if (cached) return KvStripeCustomerSchema.parse(JSON.parse(cached));

  // Fallback: fetch from Stripe API and re-populate cache (self-heals after Redis migration data loss)
  if (!stripe) return null;

  try {
    const result = await syncStripeDataToKV(customerId, companyId);
    return result?.data ?? null;
  } catch (error) {
    log.error("Failed to sync stripe data from API fallback", { error });
    return null;
  }
}

const KvStripeUserSchema = z.string().nullish();

export async function getStripeCustomerId(companyId: string) {
  if (CarbonEdition !== Edition.Cloud) {
    return null;
  }

  const cached = KvStripeUserSchema.parse(
    await redis.get(`stripe:company:${companyId}`)
  );
  if (cached) return cached;

  // Fallback: check companyPlan table
  const serviceRole = getCarbonServiceRole();
  const { data } = await serviceRole
    .from("companyPlan")
    .select("stripeCustomerId")
    .eq("id", companyId)
    .single();

  const customerId = data?.stripeCustomerId;
  if (customerId) {
    await redis.set(`stripe:company:${companyId}`, customerId);
  }

  return customerId ?? null;
}

function getStripeWebhookEvent({
  body,
  signature
}: {
  body: string;
  signature: string;
}) {
  if (!stripe) {
    throw new Error("Stripe is not initialized");
  }

  try {
    const event = stripe.webhooks.constructEvent(
      body,
      signature,
      process.env.STRIPE_WEBHOOK_SECRET!
    );
    return { success: true as const, event: event, error: null };
  } catch (error) {
    return { success: false as const, error: error as Error, event: null };
  }
}

/**
 * A company gets one free trial: any earlier subscription means it was used.
 */
export async function hasUsedFreeTrial(companyId: string) {
  if (CarbonEdition !== Edition.Cloud || !stripe) {
    return false;
  }

  const customerId = await getStripeCustomerId(companyId);
  if (!customerId) {
    return false;
  }

  const subscriptions = await stripe.subscriptions.list({
    customer: customerId,
    status: "all",
    limit: 1
  });

  return subscriptions.data.length > 0;
}

export async function getCheckoutUrl({
  planId,
  userId,
  companyId,
  email,
  name
}: {
  planId: string;
  userId: string;
  companyId: string;
  email: string;
  name?: string | null;
}) {
  if (CarbonEdition !== Edition.Cloud) {
    return "";
  }

  const customerId = await getStripeCustomerId(companyId);
  let stripeCustomerId = customerId;

  if (!stripeCustomerId) {
    // Create a new customer if one doesn't exist
    const customer = await createStripeCustomer({
      userId,
      companyId,
      email,
      name
    });
    stripeCustomerId = customer.id;
  }

  const serviceRole = getCarbonServiceRole();
  const [plan, usedFreeTrial] = await Promise.all([
    getPlanById(serviceRole, planId),
    hasUsedFreeTrial(companyId)
  ]);
  const trialPeriodDays = usedFreeTrial
    ? 0
    : (plan.data?.stripeTrialPeriodDays ?? 0);
  const checkoutSession = await stripe!.checkout.sessions.create({
    customer: stripeCustomerId,
    line_items: [
      {
        price: plan.data?.stripePriceId ?? "",
        quantity: 1
      }
    ],
    mode: "subscription",
    success_url: `${getAppUrl()}/api/webhook/stripe`,
    cancel_url: `${getAppUrl()}/api/webhook/stripe`,
    payment_method_types: ["card", "us_bank_account", "cashapp"],
    billing_address_collection: "required",
    automatic_tax: { enabled: true },
    tax_id_collection: { enabled: true, required: "never" },
    customer_update: { name: "auto", address: "auto" },
    ...(trialPeriodDays > 0 && {
      subscription_data: { trial_period_days: trialPeriodDays }
    }),
    metadata: {
      userId,
      companyId
    }
  });

  if (!checkoutSession.url) {
    throw new Error("Failed to create checkout session");
  }

  return checkoutSession.url;
}

export async function getBillingPortalRedirectUrl({
  companyId,
  priceIds
}: {
  companyId: string;
  priceIds?: string[];
}) {
  if (!stripe) {
    throw new Error("Stripe is not initialized");
  }

  if (CarbonEdition !== Edition.Cloud) {
    return getAppUrl();
  }

  const customerId = await getStripeCustomerId(companyId);
  if (!customerId) {
    throw new Error("Customer not found");
  }

  const portalSession = await stripe.billingPortal.sessions.create({
    customer: customerId,
    return_url: `${getAppUrl()}/x/settings/company`
  });

  if (!portalSession.url) {
    throw new Error("Failed to create portal session");
  }

  return portalSession.url;
}

async function upsertCompanyPlan(
  client: SupabaseClient<Database>,
  companyPlan: Database["public"]["Tables"]["companyPlan"]["Insert"]
) {
  return client.from("companyPlan").upsert(companyPlan);
}

function isAllowedEventType<TEvent extends Stripe.Event>(
  event: TEvent
): event is TEvent & { type: AllowedEventType } {
  return allowedEventTypes.includes(event.type as AllowedEventType);
}

export async function processStripeEvent({
  body,
  signature
}: {
  body: string;
  signature: string;
}) {
  if (CarbonEdition !== Edition.Cloud) {
    return;
  }

  const {
    event,
    success: eventSuccess,
    error: eventError
  } = getStripeWebhookEvent({ body, signature });

  if (!eventSuccess) {
    throw new Error(`Stripe webhook event error: ${eventError.message}`);
  }

  if (!isAllowedEventType(event)) {
    log.warning(
      "Received an untracked event. Configure webhook event types in your Stripe dashboard.",
      { type: event.type }
    );
    return;
  }

  const eventType = event.type;

  if (eventType === "checkout.session.completed") {
    const data = event.data.object as Stripe.Checkout.Session;
    const { customer } = data;

    const companyId = data.metadata?.companyId;
    const userId = data.metadata?.userId;

    if (!companyId || !userId) {
      log.error("Missing required metadata in checkout session", {
        metadata: data.metadata
      });
      throw new Error("Missing required metadata in checkout session");
    }

    if (typeof customer !== "string") {
      throw new Error("Stripe webhook handler failed");
    }

    const collectedTaxId = data.customer_details?.tax_ids?.[0]?.value;

    try {
      await Promise.all([
        syncStripeDataToKV(customer, companyId),
        sendNewCustomerNotification(
          customer,
          companyId,
          userId,
          data.customer_details?.email ?? undefined
        ),
        collectedTaxId
          ? getCarbonServiceRole()
              .from("company")
              .update({ taxId: collectedTaxId })
              .eq("id", companyId)
          : Promise.resolve()
      ]);
    } catch (error) {
      log.error("Error processing webhook", { error });
      throw new Error("Stripe webhook handler failed");
    }
  } else if (eventType === "customer.subscription.updated") {
    const data = event.data.object as Stripe.Subscription;
    const { customer } = data;

    if (typeof customer !== "string") {
      throw new Error("Stripe webhook handler failed");
    }

    try {
      await syncStripeDataToKV(customer);
    } catch (error) {
      log.error("Error processing webhook", { error });
      throw new Error("Stripe webhook handler failed");
    }
  } else if (eventType === "customer.subscription.deleted") {
    const data = event.data.object as Stripe.Subscription;
    const { customer } = data;

    if (typeof customer !== "string") {
      throw new Error("Stripe webhook handler failed");
    }

    try {
      const serviceRole = getCarbonServiceRole();
      const key = `stripe:customer:${customer}`;

      await Promise.all([
        redis.del(key),
        serviceRole
          .from("companyPlan")
          .delete()
          .eq("stripeCustomerId", customer)
      ]);
    } catch (error) {
      log.error("Error processing webhook", { error });
      throw new Error("Stripe webhook handler failed");
    }
  } else if (
    eventType === "invoice.sent" ||
    eventType === "invoice.payment_succeeded" ||
    eventType === "invoice.payment_failed"
  ) {
    async.background(
      () => forwardToGtm(eventType, { invoice: event.data.object }),
      (error) => log.error("gtm-events forward failed", { error })
    );
  }
}

async function sendNewCustomerNotification(
  customerId: string,
  companyId: string,
  userId: string,
  email?: string
) {
  if (!stripe) {
    throw new Error("Stripe is not initialized");
  }

  const subscriptions = await stripe.subscriptions.list({
    customer: customerId,
    limit: 1,
    status: "all",
    expand: ["data.default_payment_method"]
  });

  const serviceRole = getCarbonServiceRole();
  const subscription = subscriptions.data[0];

  const plan = await getPlanByPriceId(
    serviceRole,
    subscription?.items.data[0]?.price.id ?? ""
  );

  if (CarbonEdition === Edition.Cloud) {
    async.background(
      () =>
        trigger("onboard", {
          type: "customer",
          companyId,
          userId,
          plan: plan.data?.name
        }),
      (error) =>
        log.error("Failed to start the onboarding job", { companyId, error })
    );
  }
}

export async function syncStripeDataToKV(
  customerId: string,
  companyIdFromMetadata?: string
) {
  if (!stripe) {
    throw new Error("Stripe is not initialized");
  }

  const key = `stripe:customer:${customerId}`;
  let companyId = companyIdFromMetadata;
  const serviceRole = getCarbonServiceRole();

  const subscriptions = await stripe.subscriptions.list({
    customer: customerId,
    limit: 1,
    status: "all",
    expand: ["data.default_payment_method"]
  });

  if (subscriptions.data.length === 0) {
    await redis.del(key);
    return null;
  }

  if (!companyId) {
    const companyPlan = await serviceRole
      .from("companyPlan")
      .select("*")
      .eq("stripeCustomerId", customerId)
      .single();

    companyId = companyPlan.data?.id;
  }

  const subscription = subscriptions.data[0];
  const plan = await getPlanByPriceId(
    serviceRole,
    subscription?.items.data[0]?.price.id ?? ""
  );

  const subDataResult = KvStripeCustomerSchema.safeParse({
    subscriptionId: subscription?.id ?? "",
    status: subscription?.status ?? "active",
    planId: plan.data?.id ?? null,
    priceId: subscription?.items.data[0]?.price.id ?? "",
    currentPeriodStart: subscription?.items.data[0]?.current_period_start ?? 0,
    currentPeriodEnd: subscription?.items.data[0]?.current_period_end ?? 0,
    cancelAtPeriodEnd: subscription?.cancel_at_period_end ?? false,
    paymentMethod:
      subscription?.default_payment_method &&
      typeof subscription?.default_payment_method !== "string"
        ? {
            brand: subscription?.default_payment_method?.card?.brand ?? null,
            last4: subscription?.default_payment_method?.card?.last4 ?? null
          }
        : null
  });

  if (!subDataResult.success) {
    log.error("Failed to parse subscription data", {
      error: subDataResult.error
    });
    throw new Error("Failed to parse subscription data");
  }

  const subData = subDataResult.data;

  if (companyId) {
    const companyPlanData: Database["public"]["Tables"]["companyPlan"]["Insert"] =
      {
        id: companyId,
        planId: plan.data?.id ?? "",
        tasksLimit: plan.data?.tasksLimit ?? 0,
        aiTokensLimit: plan.data?.aiTokensLimit ?? 0,
        usersLimit: 10, // Default value as defined in the migration
        stripeSubscriptionStatus: (subData.cancelAtPeriodEnd
          ? "Canceled"
          : ["active", "trialing"].includes(subData.status)
            ? "Active"
            : "Inactive") as "Active" | "Inactive" | "Canceled",
        stripeCustomerId: customerId,
        stripeSubscriptionId: subData.subscriptionId,
        subscriptionStartDate: new Date(
          subData.currentPeriodStart * 1000
        ).toISOString()
      };

    const [, companyPlan] = await Promise.all([
      redis.set(key, JSON.stringify(subData)),
      upsertCompanyPlan(serviceRole, companyPlanData)
    ]);

    if (companyPlan.error) {
      log.error("Failed to upsert company plan", { error: companyPlan.error });
    }
    await redis.del(companyPlanCacheKey(companyId));
  } else {
    log.error("no company id, skipping company plan upsert");
  }

  return subDataResult;
}

export async function updateActiveUsers({
  subscriptionId,
  activeUsers
}: {
  subscriptionId: string;
  activeUsers: number;
}) {
  if (!stripe) {
    throw new Error("Stripe is not initialized");
  }

  await stripe.subscriptionItems.update(subscriptionId, {
    quantity: activeUsers
  });
}

export async function updateSubscriptionQuantityForCompany(companyId: string) {
  if (CarbonEdition !== Edition.Cloud || !stripe) {
    return;
  }

  try {
    const serviceRole = getCarbonServiceRole();

    // Get company plan with plan details
    const companyPlanResult = await serviceRole
      .from("companyPlan")
      .select(
        `
        stripeSubscriptionId,
        plan!inner(
          userBasedPricing
        )
      `
      )
      .eq("id", companyId)
      .single();

    if (companyPlanResult.error || !companyPlanResult.data) {
      log.debug("No company plan found for company", { companyId });
      return;
    }

    const { stripeSubscriptionId, plan } = companyPlanResult.data;

    // Only update if userBasedPricing is true and we have a subscription
    if (!plan?.userBasedPricing || !stripeSubscriptionId) {
      return;
    }

    // Count active users
    const activeUsersResult = await serviceRole
      .from("userToCompany")
      .select("userId, ...user(email)")
      .eq("companyId", companyId);

    if (activeUsersResult.error) {
      log.error("Failed to count active users for company", {
        companyId,
        error: activeUsersResult.error
      });
      return;
    }

    const activeUserCount =
      activeUsersResult.data?.filter(
        (user) => !(user?.email).includes("@carbon.ms")
      ).length || 1;

    // Get the subscription from Stripe to find the subscription item
    const subscription =
      await stripe.subscriptions.retrieve(stripeSubscriptionId);

    if (
      !subscription ||
      !subscription.items ||
      subscription.items.data.length === 0
    ) {
      log.error("No subscription items found for subscription", {
        stripeSubscriptionId
      });
      return;
    }

    // Update the quantity on the first subscription item
    const subscriptionItemId = subscription?.items.data[0]?.id ?? "";

    // A paused subscription (pause_collection set) rejects any update that would
    // create prorated invoice items. Keep the seat count in sync for when it
    // resumes by skipping proration in that case; unpaused subs keep the default.
    const isPaused = !!subscription.pause_collection;

    await stripe.subscriptionItems.update(subscriptionItemId, {
      quantity: activeUserCount,
      ...(isPaused ? { proration_behavior: "none" as const } : {})
    });

    log.debug("Updated Stripe subscription quantity", {
      stripeSubscriptionId,
      quantity: activeUserCount,
      companyId
    });
  } catch (error) {
    // Log error but don't throw - we don't want to block user operations
    log.error("Failed to update Stripe subscription quantity for company", {
      companyId,
      error
    });
  }
}
