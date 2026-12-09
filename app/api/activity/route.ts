import { getActivity } from "@/lib/pipeline";

export const dynamic = "force-dynamic";

export function GET() {
  return Response.json(getActivity());
}
