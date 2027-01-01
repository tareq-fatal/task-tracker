"use client";

import { useState } from "react";
import { Check, Copy } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useT } from "@/components/i18n-provider";

/** Eine Adresse zum Kopieren. */
export function CopyAddress({ value }: { value: string }) {
  const { t } = useT();
  const [copied, setCopied] = useState(false);
  return (
    <div className="mt-2 flex items-center gap-2">
      <code dir="ltr" className="min-w-0 flex-1 select-all break-all rounded-md bg-muted px-3 py-2 text-xs">{value}</code>
      <Button
        type="button"
        size="sm"
        variant="outline"
        onClick={() => navigator.clipboard?.writeText(value).then(() => setCopied(true)).catch(() => {})}
      >
        {copied ? <Check className="me-1 h-4 w-4" /> : <Copy className="me-1 h-4 w-4" />}
        {copied ? t("invite.copied") : t("invite.copy")}
      </Button>
    </div>
  );
}
