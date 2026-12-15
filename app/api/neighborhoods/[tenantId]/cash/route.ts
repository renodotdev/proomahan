import { getVerifiedSession } from "@/lib/neon/auth-server";
import { cashBook, changeCashBook } from "@/lib/neon/cash-book";
import { apiError, assertSameOrigin, jsonBody } from "@/lib/neon/request";
import { DatabaseAccessError } from "@/lib/neon/tenant-context";
import { paymentOptions, recordUnitPayment } from "@/lib/neon/unit-payments";

type Context = { params: Promise<{ tenantId: string }> };
const headers = { "Cache-Control": "private, no-store" };

export async function GET(request: Request, { params }: Context) {
  try {
    const { data: session } = await getVerifiedSession();
    if (!session?.user) throw new DatabaseAccessError("Silakan masuk terlebih dahulu.", 401);
    const { tenantId } = await params;
    const query = new URL(request.url).searchParams;
    const result = query.has("paymentOptions") ? await paymentOptions(session.user.id, tenantId) : await cashBook(session.user.id, tenantId, query);
    return Response.json(result, { headers });
  } catch (error) { return apiError(error); }
}

export async function POST(request: Request, { params }: Context) {
  try {
    assertSameOrigin(request);
    const { data: session } = await getVerifiedSession();
    if (!session?.user) throw new DatabaseAccessError("Silakan masuk terlebih dahulu.", 401);
    const { tenantId } = await params;
    const body = await jsonBody(request);
    const change = body.action === "record-payment" ? recordUnitPayment : changeCashBook;
    return Response.json(await change(session.user.id, tenantId, body), { headers });
  } catch (error) { return apiError(error); }
}
