import type { Metadata } from "next";
import { AccountIntro, AccountPageBody } from "@/components/account/AccountPage";
import { SitePage } from "@/components/home/SitePage";
import { I18nProvider } from "@/i18n/I18nProvider";
import enCommon from "@/i18n/messages/en/common.json";
import enGame from "@/i18n/messages/en/game.json";
import enMenu from "@/i18n/messages/en/menu.json";
import enSettings from "@/i18n/messages/en/settings.json";
import type { MessageNamespace, PartialMessages } from "@/i18n/types";
import { SITE_NAME } from "@/lib/site";

const ACCOUNT_NAMESPACES: readonly MessageNamespace[] = ["settings", "common", "game", "menu"];
const ACCOUNT_FULL_NAMESPACES: readonly MessageNamespace[] = ["common", "game"];
const ACCOUNT_ENGLISH: PartialMessages = {
  settings: { account: enSettings.account },
  common: enCommon,
  game: enGame,
  menu: { title: { terms: enMenu.title.terms } },
};

// The account outside the game: sign in, see what the account holds, sign out or delete it. App stores ask for a web
// page that deletes an account; this is it, and it needs nothing of the game to load
const DESCRIPTION = "Sign in to your LibreCorsa account to manage your driver names, linked sign-ins, and devices, or delete your account.";

export const metadata: Metadata = {
  title: "Account",
  description: DESCRIPTION,
  alternates: { canonical: "/account" },
  openGraph: { type: "website", url: "/account", siteName: SITE_NAME, title: `Account | ${SITE_NAME}`, description: DESCRIPTION, locale: "en_US" },
  twitter: { card: "summary", title: `Account | ${SITE_NAME}`, description: DESCRIPTION },
};

export default function AccountPage() {
  return (
    <I18nProvider namespaces={ACCOUNT_NAMESPACES} english={ACCOUNT_ENGLISH} fullNamespaces={ACCOUNT_FULL_NAMESPACES}>
      <SitePage>
        <AccountIntro />
        <AccountPageBody />
      </SitePage>
    </I18nProvider>
  );
}
