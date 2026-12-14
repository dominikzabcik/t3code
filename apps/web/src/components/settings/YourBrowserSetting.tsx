import { useAtomValue } from "@effect/atom-react";
import type { BrowserExtensionPairingCode, EnvironmentId } from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react";
import { useState } from "react";

import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { browserExtensionEnvironment } from "~/state/browserExtension";
import { useEnvironmentQuery } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { SettingsRow } from "./settingsLayout";
import { useSettingsScope } from "./SettingsScopeContext";
import { useSearchableSetting } from "./settingsSearch";

export function YourBrowserSetting() {
  const { environment } = useSettingsScope();
  const connected =
    environment?.connection.phase === "connected" && environment.serverConfig !== null;
  return (
    <YourBrowserRow
      key={environment?.environmentId ?? "none"}
      environmentId={connected ? environment.environmentId : null}
      environmentLabel={environment?.label ?? null}
    />
  );
}

function YourBrowserRow({
  environmentId,
  environmentLabel,
}: {
  readonly environmentId: EnvironmentId | null;
  readonly environmentLabel: string | null;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const searchableSetting = useSearchableSetting();
  const query = useEnvironmentQuery(
    environmentId === null ? null : browserExtensionEnvironment.state({ environmentId, input: {} }),
    resolve,
  );
  const canPair = useAtomValue(
    browserExtensionEnvironment.createPairingCode.permissionAtom(environmentId),
  );
  const createPairingCode = useAtomCommand(browserExtensionEnvironment.createPairingCode);
  const unpair = useAtomCommand(browserExtensionEnvironment.unpair);
  const [pending, setPending] = useState(false);
  // The code stays up until a browser pairs with it, which changes `pairedAt`.
  const [issued, setIssued] = useState<{
    readonly code: BrowserExtensionPairingCode;
    readonly pairedAt: string | null;
  } | null>(null);
  const { copyToClipboard, isCopied } = useCopyToClipboard();

  const state = query.data;
  const paired = state?.paired ?? null;
  const live = state?.connected ?? null;
  const code = issued && issued.pairedAt === (paired?.pairedAt ?? null) ? issued.code : null;
  const disabled = environmentId === null || !canPair || pending;

  const run = async (action: () => Promise<unknown>) => {
    setPending(true);
    await action().finally(() => setPending(false));
  };
  const connect = () =>
    run(async () => {
      if (environmentId === null) return;
      const result = await createPairingCode({ environmentId, input: {} });
      if (result._tag === "Success")
        setIssued({ code: result.value, pairedAt: paired?.pairedAt ?? null });
    });
  const forget = () =>
    run(async () => {
      if (environmentId === null) return;
      setIssued(null);
      await unpair({ environmentId, input: {} });
    });

  const status = live ? (
    <Badge variant="success">{gt`Connected`}</Badge>
  ) : paired ? (
    <Badge variant="outline">{gt`Offline`}</Badge>
  ) : null;

  return (
    <SettingsRow
      {...searchableSetting("your-browser")}
      title={gt`Browser extension`}
      status={status}
      description={
        environmentLabel
          ? gt`Let agents use tabs in Chrome, Dia, Arc or Brave on ${{ environment: environmentLabel }}, where you are already signed in. The browser asks you before an agent controls each site.`
          : gt`Let agents use tabs in your own Chrome, Dia, Arc or Brave, where you are already signed in. The browser asks you before an agent controls each site.`
      }
      control={
        <div className="flex gap-2">
          {paired ? (
            <Button variant="outline" disabled={disabled} onClick={forget}>
              {gt`Unpair`}
            </Button>
          ) : null}
          <Button variant={paired ? "outline" : "default"} disabled={disabled} onClick={connect}>
            {paired ? gt`Pair again` : gt`Connect browser`}
          </Button>
        </div>
      }
    >
      {code ? (
        <div className="flex flex-col gap-2 text-muted-foreground text-sm">
          <p>{gt`In the T3 Code Browser extension, paste this code and click Connect. It works once, for five minutes.`}</p>
          <div className="flex items-center gap-2">
            <code className="rounded-md bg-muted px-2 py-1 font-mono text-foreground">
              {code.code}
            </code>
            <Button
              variant="outline"
              size="compact"
              onClick={() => copyToClipboard(code.code, undefined)}
            >
              {isCopied ? gt`Copied` : gt`Copy`}
            </Button>
          </div>
        </div>
      ) : null}
    </SettingsRow>
  );
}
