import { useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";
import type { SheetHeader } from "@/components/adaptive-modal-sheet";
import { AdaptiveModalSheet } from "@/components/adaptive-modal-sheet";
import type { ProviderSheetFrame } from "./sheet-frame";
import { OVERLAY_SHEET_FRAME } from "./sheet-frame";
import { ModelSourceEditor } from "./model-source-editor";

export interface AddProviderSheetProps {
  serverId: string;
  visible: boolean;
  onClose: () => void;
  onAdded: (providerId: string) => void;
  frame?: ProviderSheetFrame;
}

export function AddProviderSheet({
  serverId,
  visible,
  onClose,
  onAdded,
  frame = OVERLAY_SHEET_FRAME,
}: AddProviderSheetProps) {
  const { t } = useTranslation();
  const handleSaved = useCallback(
    (providerId: string) => {
      onClose();
      onAdded(providerId);
    },
    [onAdded, onClose],
  );
  const header = useMemo<SheetHeader>(
    () => ({
      title: t("settings.providers.modelSource.newTitle"),
      back: frame.returns
        ? {
            onPress: onClose,
            accessibilityLabel: t("settings.providers.detail.backToProviders"),
          }
        : undefined,
    }),
    [frame.returns, onClose, t],
  );

  return (
    <AdaptiveModalSheet
      header={header}
      visible={visible}
      onClose={onClose}
      showCloseButton={!frame.returns}
      desktopMaxWidth={frame.desktopMaxWidth}
      desktopHeight={frame.desktopHeight}
      snapPoints={frame.snapPoints}
      testID="add-provider-sheet"
    >
      <ModelSourceEditor serverId={serverId} onSaved={handleSaved} onCancel={onClose} />
    </AdaptiveModalSheet>
  );
}
