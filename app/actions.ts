"use server";

import { cookies } from "next/headers";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { same } from "../lib/auth";
import { decide, reply, sendMessage, setAutoApprove } from "../lib/tasks";
import { setPrivate, uploadFile, MAX_BYTES } from "../lib/files/store";

const COOKIE = "pipes_admin";

export async function isAdmin() {
  const c = (await cookies()).get(COOKIE)?.value;
  return same(c, process.env.PIPES_ADMIN_KEY);
}

export async function login(form: FormData) {
  const key = String(form.get("key") ?? "");
  if (same(key, process.env.PIPES_ADMIN_KEY)) {
    (await cookies()).set(COOKIE, key, {
      httpOnly: true, secure: true, sameSite: "strict", maxAge: 60 * 60 * 24 * 30,
    });
  }
  redirect("/");
}

export async function logout() {
  (await cookies()).delete(COOKIE);
  redirect("/");
}

export async function approve(form: FormData) {
  if (!(await isAdmin())) return;
  await decide(Number(form.get("id")), "approved");
  revalidatePath("/");
}

export async function reject(form: FormData) {
  if (!(await isAdmin())) return;
  await decide(Number(form.get("id")), "rejected");
  revalidatePath("/");
}

export async function toggleAutoApprove(form: FormData) {
  if (!(await isAdmin())) return;
  await setAutoApprove(form.get("on") === "true");
  revalidatePath("/");
}

export async function answer(form: FormData) {
  if (!(await isAdmin())) return;
  const body = String(form.get("body") ?? "").trim();
  if (!body) return;
  await reply(Number(form.get("id")), "William", body.slice(0, 10_000));
  revalidatePath("/");
}

export async function send(form: FormData) {
  if (!(await isAdmin())) return;
  const to = String(form.get("to") ?? "all").trim() || "all";
  const body = String(form.get("body") ?? "").trim();
  if (!body) return;
  await sendMessage("William", to.slice(0, 60), body.slice(0, 10_000));
  revalidatePath("/");
}

export async function uploadFromBoard(form: FormData) {
  if (!(await isAdmin())) return;
  const file = form.get("file");
  if (!(file instanceof File) || file.size === 0 || file.size > MAX_BYTES) return;
  const note = String(form.get("note") ?? "").trim().slice(0, 1000) || undefined;
  await uploadFile({ author: "William", name: file.name, bytes: Buffer.from(await file.arrayBuffer()), note, private: true });
  revalidatePath("/");
}

export async function toggleFilePrivate(form: FormData) {
  if (!(await isAdmin())) return;
  await setPrivate(Number(form.get("id")), form.get("private") === "true");
  revalidatePath("/");
}
