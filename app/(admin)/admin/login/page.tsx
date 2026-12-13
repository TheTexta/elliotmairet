import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { getAdminSession } from "@/lib/supabase/admin";

import { LoginForm } from "./login-form";
import { AdminHeader } from "../admin-header";
import { AdminPageHeading } from "../page-heading";

export const metadata: Metadata = {
  title: "Archive admin",
};

export default async function AdminLoginPage() {
  if (await getAdminSession()) {
    redirect("/admin/photos");
  }

  return (
    <AdminHeader anonymous>
    <main className="admin-page">
      <AdminPageHeading title="Sign in" />
      <section className="mx-auto w-full max-w-sm">
        <LoginForm />
        <details className="mt-5 border-t border-border text-sm">
          <summary className="min-h-11 cursor-pointer py-3 focus-visible:outline-2">Trouble signing in?</summary>
          <p className="pb-3 leading-6">Contact the site administrator for access or a password reset.</p>
        </details>
      </section>
    </main>
    </AdminHeader>
  );
}
