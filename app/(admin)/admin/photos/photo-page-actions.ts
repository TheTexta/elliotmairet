"use server";

import { redirect } from "next/navigation";
import { refresh } from "next/cache";
import { deletePhotographAction } from "../actions";
import { galleryReturnHref } from "./archive-state";

export async function removePhotographAndReturnAction(id: string, returnHref: string) {
  const result = await deletePhotographAction(id);
  refresh();
  const destination = new URL(galleryReturnHref(returnHref), "https://admin.invalid");
  destination.searchParams.set("removed", result.message?.includes("pending") ? "pending" : "done");
  redirect(`${destination.pathname}${destination.search}`);
}
