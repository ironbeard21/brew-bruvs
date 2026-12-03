// SPDX-License-Identifier: AGPL-3.0-or-later
import { useLocalSearchParams } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { useCurrentUser } from "../src/api/auth";
import { useBatchDetail, useBatches, useBatchReadings } from "../src/api/batches";
import { useBatchStats } from "../src/api/inventory";
import { useRecipeDetail } from "../src/api/recipes";
import { AppShell } from "../src/components/AppShell";
import { LabelDesigner } from "../src/components/labels/LabelDesigner";
import { useOptionalBrewery } from "../src/state/brewery";
import { useServer } from "../src/state/server";

export default function LabelsScreen() {
  const params = useLocalSearchParams<{ batchId?: string }>();
  const initialBatchId =
    typeof params.batchId === "string" && params.batchId.trim() ? params.batchId.trim() : null;

  const { serverUrl, authToken } = useServer();
  const { activeBreweryId, breweries } = useOptionalBrewery();

  const [selectedBatchId, setSelectedBatchId] = useState<string | null>(initialBatchId);
  const appliedParamRef = useRef<string | null>(initialBatchId);

  // Apply a newly navigated batchId param only once so the user can still switch batches
  // or clear to a blank label freely without being locked to the starting URL param.
  useEffect(() => {
    if (initialBatchId && appliedParamRef.current !== initialBatchId) {
      appliedParamRef.current = initialBatchId;
      setSelectedBatchId(initialBatchId);
    }
  }, [initialBatchId]);

  const currentUser = useCurrentUser(serverUrl, authToken);
  const batchesQuery = useBatches(serverUrl, authToken, {
    breweryId: activeBreweryId,
    enabled: Boolean(serverUrl),
  });
  const detailQuery = useBatchDetail(serverUrl, authToken, selectedBatchId);
  const readingsQuery = useBatchReadings(serverUrl, authToken, selectedBatchId);
  const statsQuery = useBatchStats(serverUrl, authToken, selectedBatchId);
  const recipeQuery = useRecipeDetail(serverUrl, authToken, detailQuery.data?.recipe.id ?? null);

  const batchOwnerBrewery =
    detailQuery.data?.owner.type === "brewery"
      ? breweries.find((b) => b.id === detailQuery.data?.owner.id)
      : null;
  const producerName = batchOwnerBrewery?.name ?? currentUser.data?.displayName ?? null;

  const activeBatchId = serverUrl ? selectedBatchId : null;
  const attributionStatus: "ready" | "loading" | "error" = !activeBatchId
    ? "ready"
    : detailQuery.isError || recipeQuery.isError
      ? "error"
      : detailQuery.isSuccess && recipeQuery.isSuccess
        ? "ready"
        : "loading";

  return (
    <AppShell
      title="Label Designer"
      subtitle="Design print-ready bottle and can labels for beer, mead, wine, and cider."
    >
      <LabelDesigner
        batches={batchesQuery.data ?? []}
        selectedBatchId={activeBatchId}
        onSelectBatchId={setSelectedBatchId}
        batchDetail={detailQuery.data ?? null}
        batchReadings={readingsQuery.data ?? []}
        batchStats={statsQuery.data?.stats ?? null}
        batchRecipe={recipeQuery.data ?? null}
        batchLoading={Boolean(selectedBatchId && detailQuery.isPending)}
        attributionStatus={attributionStatus}
        onRetryAttribution={() => {
          void detailQuery.refetch();
          void recipeQuery.refetch();
        }}
        producerName={producerName}
      />
    </AppShell>
  );
}
