import { NextResponse } from "next/server";
import { z } from "zod";

import { requireStaff } from "@/lib/auth/require-staff";
import { getPool } from "@/lib/db/pool";
import { invoiceDetailsResponseSchema } from "@/lib/api/contracts/invoice-details";

export const runtime = "nodejs";

const paramsSchema = z.object({
  id: z.string().uuid(),
});

const invoiceRowSchema = z.object({
  invoice_id: z.string().uuid(),
  invoice_number: z.string(),
  invoice_version: z.number().int().positive(),
  invoice_created_at: z.string(),
  day_id: z.string().uuid(),
  van_code: z.string(),
  business_date: z.string(),
  day_state: z.enum(["OPEN", "CLOSED", "PREPARING"]),
  visit_id: z.string().uuid(),
  customer_name: z.string(),
  lines: z.array(z.object({
    id: z.string(),
    productName: z.string(),
    unit: z.string(),
    quantity: z.number(),
    unitPriceCents: z.string(),
    lineTotalCents: z.string(),
  })),
  payments: z.array(z.object({
    id: z.string(),
    amountCents: z.string(),
    receivedAt: z.string(),
    receivedBy: z.string(),
  })),
  corrections: z.array(z.object({
    id: z.string(),
    productName: z.string(),
    oldQuantity: z.number(),
    newQuantity: z.number(),
    reason: z.string(),
    correctedAt: z.string(),
    correctedBy: z.string(),
  })),
});

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const access = await requireStaff(["DRIVER", "SUPERVISOR"]);

  if (!access.ok) {
    return access.response;
  }

  const params = paramsSchema.safeParse(await context.params);

  if (!params.success) {
    return NextResponse.json(
      {
        success: false,
        error: {
          code: "INVALID_REQUEST",
          message: "The invoice ID is invalid.",
          retryable: false,
        },
      },
      { status: 422, headers: { "Cache-Control": "private, no-store" } },
    );
  }

  try {
    const result = await getPool().query(
      `SELECT
         invoice.id AS invoice_id,
         invoice.number::text AS invoice_number,
         invoice.version AS invoice_version,
         invoice.created_at::text AS invoice_created_at,
         day.id AS day_id,
         day.van_code,
         day.business_date::text AS business_date,
         day.state AS day_state,
         visit.id AS visit_id,
         customer.name AS customer_name,

         COALESCE(lines.items, '[]'::jsonb) AS lines,
         COALESCE(payments.items, '[]'::jsonb) AS payments,
         COALESCE(corrections.items, '[]'::jsonb) AS corrections

       FROM routebook.invoices AS invoice
       JOIN routebook.visits AS visit
         ON visit.id = invoice.visit_id
       JOIN routebook.van_days AS day
         ON day.id = visit.day_id
       JOIN routebook.customers AS customer
         ON customer.id = visit.customer_id

       LEFT JOIN LATERAL (
         SELECT jsonb_agg(
           jsonb_build_object(
             'id', line.id,
             'productName', product.name,
             'unit', product.unit,
             'quantity', line.quantity,
             'unitPriceCents', line.unit_price_cents::text,
             'lineTotalCents',
               (line.quantity::numeric * line.unit_price_cents)::text
           )
           ORDER BY product.name
         ) AS items
         FROM routebook.invoice_lines AS line
         JOIN routebook.products AS product
           ON product.id = line.product_id
         WHERE line.invoice_id = invoice.id
       ) AS lines ON true

       LEFT JOIN LATERAL (
         SELECT jsonb_agg(
           jsonb_build_object(
             'id', payment.id,
             'amountCents', payment.amount_cents::text,
             'receivedAt', payment.received_at,
             'receivedBy', COALESCE(profile.display_name, 'Unknown')
           )
           ORDER BY payment.received_at, payment.id
         ) AS items
         FROM routebook.payments AS payment
         LEFT JOIN routebook.staff_profiles AS profile
           ON profile.id = payment.received_by
         WHERE payment.invoice_id = invoice.id
       ) AS payments ON true

       LEFT JOIN LATERAL (
         SELECT jsonb_agg(
           jsonb_build_object(
             'id', correction.id,
             'productName', product.name,
             'oldQuantity', correction.old_qty,
             'newQuantity', correction.new_qty,
             'reason', correction.reason,
             'correctedAt', correction.created_at,
             'correctedBy', COALESCE(profile.display_name, 'Unknown')
           )
           ORDER BY correction.created_at, correction.resulting_version
         ) AS items
         FROM routebook.invoice_corrections AS correction
         JOIN routebook.invoice_lines AS line
           ON line.id = correction.line_id
         JOIN routebook.products AS product
           ON product.id = line.product_id
         LEFT JOIN routebook.staff_profiles AS profile
           ON profile.id = correction.actor_id
         WHERE correction.invoice_id = invoice.id
       ) AS corrections ON true

       WHERE invoice.id = $1
         AND ($3 = 'SUPERVISOR' OR day.driver_id = $2)
       LIMIT 1`,
      [params.data.id, access.profile.id, access.profile.role],
    );

    if (result.rows.length === 0) {
      return NextResponse.json(
        {
          success: false,
          error: {
            code: "NOT_FOUND",
            message: "Invoice was not found.",
            retryable: false,
          },
        },
        { status: 404, headers: { "Cache-Control": "private, no-store" } },
      );
    }

    const row = invoiceRowSchema.parse(result.rows[0]);

    const totalCents = row.lines.reduce(
      (sum, line) => sum + BigInt(line.lineTotalCents),
      0n,
    );

    const paidCents = row.payments.reduce(
      (sum, payment) => sum + BigInt(payment.amountCents),
      0n,
    );

    const outstandingCents =
      totalCents > paidCents ? totalCents - paidCents : 0n;

    const excessPaymentCents =
      paidCents > totalCents ? paidCents - totalCents : 0n;

    const response = invoiceDetailsResponseSchema.parse({
      success: true,
      data: {
        invoice: {
          id: row.invoice_id,
          number: row.invoice_number,
          version: row.invoice_version,
          createdAt: row.invoice_created_at,
        },
        vanDay: {
          id: row.day_id,
          vanCode: row.van_code,
          businessDate: row.business_date,
          state: row.day_state,
        },
        visit: {
          id: row.visit_id,
          customerName: row.customer_name,
        },
        lines: row.lines,
        payments: row.payments,
        corrections: row.corrections,
        totals: {
          totalCents: totalCents.toString(),
          paidCents: paidCents.toString(),
          outstandingCents: outstandingCents.toString(),
          excessPaymentCents: excessPaymentCents.toString(),
          reviewRequired: excessPaymentCents > 0n,
        },
      },
    });

    return NextResponse.json(response, {
      headers: { "Cache-Control": "private, no-store" },
    });
  } catch {
    const requestId = crypto.randomUUID();

    console.error("Invoice details request failed", { requestId });

    return NextResponse.json(
      {
        success: false,
        error: {
          code: "INTERNAL_ERROR",
          message: "Invoice details could not be loaded.",
          retryable: false,
          requestId,
        },
      },
      { status: 500, headers: { "Cache-Control": "private, no-store" } },
    );
  }
}
