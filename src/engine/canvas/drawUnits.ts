import { hasPendingInterrupt } from "../interruptStack";
import {
  computeMeleeEngagements,
  computeUnitCoverHugContacts,
  distance2D,
  evaluateTargetCover25D,
  getBaseRadiiInches,
  isUnitNonBlocking,
  isUnitOnBattlefield,
  isUnitStowed,
  isUnitUnderOverhangingDeck,
} from "../geometry";
import type {
  EntitySelection,
  MatchState,
  Point2D,
  UnitProfile,
  UnitState,
} from "../types";
import {
  BOARD_MAT_THEME,
  GRIMDARK_FX_THEME,
  LOS_AND_RING_THEME,
  PARTNER_LOCATOR_THEME,
  SIDE_TOKEN_THEME,
} from "./canvasTheme";
import {
  type ActiveUnitDragVisuals,
  type CanvasRenderContext,
  roundRectPath,
  formatSignedInches,
  computeUnderDeckUnitVisualStyle,
  type ScreenBadgeBox,
  placeNonOverlappingXRayBadge,
  computeXRayElevatedUnitVisualStyle,
  isUnitStandingOnTopSurface,
  shouldSuppressActiveBotHumanOverlays,
} from "./canvasTypes";
import type { MarkerPopKind } from "./canvasAnimations";
import {
  getFrameActiveUnitScreenRects,
  getFrameDzGuideLabelRects,
  getFrameOverlayPillRects,
  makeCenteredScreenRect,
  placeUnitZMicroTag,
  placeViewportClampedAuraRimBadge,
  registerFrameOverlayPillRect,
  registerFrameRingLabelRect,
  type ScreenRect,
} from "./labelDecollision";

export interface UnitScreenFootprintInfo {
  unitId: string;
  x: number;
  y: number;
  rxPx: number;
  ryPx: number;
  hasMarkers: boolean;
  isOoA: boolean;
}

export interface DownBadgePlacement {
  dy: number;
  codeOffsetY: number;
  tucked: boolean;
  height: number;
}

/**
 * Computes screen-space placement for a `Down` unit's `⬇ DOWN` status badge.
 * Defaults to 6-o'clock below the base rim; if that bounding box intersects any
 * nearby deployed non-OoA unit's 12-o'clock counter zone or upper disc rim, tucks
 * the badge upward inside the lower half of the `Down` unit's own disc (below its
 * short-code label) so neighbor counters remain unobstructed.
 */
export function computeDownBadgePlacement(
  unit: UnitScreenFootprintInfo,
  neighbors: readonly UnitScreenFootprintInfo[],
  pillWidthPx = 48
): DownBadgePlacement {
  const defaultDy = Math.max(unit.ryPx + 5.5, 11);
  const defaultH = 13.5;
  const pad = 2;
  const minX = unit.x - pillWidthPx * 0.5 - pad;
  const maxX = unit.x + pillWidthPx * 0.5 + pad;
  const minY = unit.y + defaultDy - defaultH * 0.5 - pad;
  const maxY = unit.y + defaultDy + defaultH * 0.5 + pad;

  let collidesNeighbor = false;
  for (const n of neighbors) {
    if (n.unitId === unit.unitId || n.isOoA) continue;
    const topZone = n.hasMarkers ? 24 : 6;
    const sideZone = Math.max(
      n.rxPx + (n.hasMarkers ? 8 : 3),
      n.hasMarkers ? 22 : n.rxPx + 3
    );
    const nMinX = n.x - sideZone;
    const nMaxX = n.x + sideZone;
    const nMinY = n.y - n.ryPx - topZone;
    const nMaxY = n.y + n.ryPx * 0.35;
    if (maxX >= nMinX && minX <= nMaxX && maxY >= nMinY && minY <= nMaxY) {
      collidesNeighbor = true;
      break;
    }
  }

  if (!collidesNeighbor) {
    return {
      dy: defaultDy,
      codeOffsetY: 0.5,
      tucked: false,
      height: defaultH,
    };
  }

  const tuckedH = 12;
  const tuckedDy = Math.min(
    defaultDy - 4,
    Math.max(6.5, Math.min(unit.ryPx - 5.5, unit.ryPx * 0.54))
  );
  const codeOffsetY = -Math.min(4.5, Math.max(2.5, unit.ryPx * 0.24));
  return {
    dy: tuckedDy,
    codeOffsetY,
    tucked: true,
    height: tuckedH,
  };
}

export function renderSortedUnitTokens(
  rc: CanvasRenderContext,
  ctx: CanvasRenderingContext2D,
  state: MatchState,
  selection: EntitySelection,
  xray: boolean
): { profile: UnitProfile; uState: UnitState; idx: number }[] {
  const allUnits = [
    ...state.rosters.south.profiles,
    ...state.rosters.north.profiles,
  ];
  const ruleset = rc.store.getRuleset();
  const combatTargetingNow = rc.store.getCombatTargeting();
  const isUnitOutOfFocus = (unitId: string, uState: UnitState): boolean => {
    const isDragged = Boolean(
      rc.dragState?.kind === "unit" && rc.dragState.unitId === unitId
    );
    const isHoveredNow = Boolean(
      (rc.hovered?.kind === "unit" && rc.hovered.id === unitId) ||
        rc.highlightedPartnerUnitId === unitId
    );
    const isCombatTargetNow = Boolean(
      combatTargetingNow &&
        (isHoveredNow || combatTargetingNow.lockedTargetUnitId === unitId)
    );
    if (xray) {
      return computeXRayElevatedUnitVisualStyle({
        xrayActive: true,
        unitZ: uState.z,
        isActivelyDragged: isDragged,
        isHoveredCombatTarget: isCombatTargetNow,
        isHoveredUnit: isHoveredNow,
        isStandingOnTopSurface: isUnitStandingOnTopSurface(
          { x: uState.x, y: uState.y },
          uState.z,
          state.terrain
        ),
      }).blurred;
    }
    return computeUnderDeckUnitVisualStyle({
      xrayActive: false,
      isUnderOverhangingDeck: Boolean(
        !uState.flags.includes("ooa") &&
          isUnitUnderOverhangingDeck(
            { x: uState.x, y: uState.y },
            uState.z,
            state.terrain
          )
      ),
      isActivelyDragged: isDragged,
      isHoveredOrTargeted: isHoveredNow || isCombatTargetNow,
    }).blurred;
  };

  const sortedUnits = allUnits
    .map((profile, idx) => ({
      profile,
      uState: state.units[profile.id],
      idx,
    }))
    .filter(
      (entry): entry is { profile: UnitProfile; uState: UnitState; idx: number } =>
        Boolean(entry.uState) && !isUnitStowed(entry.uState)
    )
    .sort((a, b) => {
      const aBlur = isUnitOutOfFocus(a.profile.id, a.uState);
      const bBlur = isUnitOutOfFocus(b.profile.id, b.uState);
      if (aBlur !== bBlur) return aBlur ? -1 : 1;
      if (Math.abs(a.uState.z - b.uState.z) > 0.05) {
        return a.uState.z - b.uState.z;
      }
      return a.idx - b.idx;
    });

  const screenFootprints: UnitScreenFootprintInfo[] = sortedUnits.map(
    ({ profile, uState }) => {
      const vPose = rc.getVisualUnitPose
        ? rc.getVisualUnitPose(profile.id, {
            x: uState.x,
            y: uState.y,
            z: uState.z,
          })
        : {
            x: uState.x,
            y: uState.y,
            z: uState.z,
            liftPx: 0,
            offsetPxX: 0,
            offsetPxY: 0,
            alpha: 1,
          };
      const baseSp = rc.worldToScreen(vPose.x, vPose.y);
      const sp = {
        x: baseSp.x + vPose.offsetPxX,
        y: baseSp.y + vPose.offsetPxY - vPose.liftPx,
      };
      const { rx, ry } = getBaseRadiiInches(profile.base);
      const hasMarkers = ruleset.markerTypes.some(
        (def) => (uState.markers[def.id] ?? 0) > 0
      );
      return {
        unitId: profile.id,
        x: sp.x,
        y: sp.y,
        rxPx: Math.max(4, rx * rc.pxPerInch),
        ryPx: Math.max(4, ry * rc.pxPerInch),
        hasMarkers,
        isOoA: uState.flags.includes("ooa"),
      };
    }
  );

  // Pass 1: All unit base discs, short-codes, and status tags (including neighbor-aware ↓ DOWN)
  for (let i = 0; i < sortedUnits.length; i++) {
    const { profile, uState } = sortedUnits[i];
    const isSelected =
      selection?.kind === "unit" && selection.id === profile.id;
    const isHovered =
      rc.hovered?.kind === "unit" && rc.hovered.id === profile.id;
    drawUnitTokenBodyAndStatuses(
      rc,
      ctx,
      profile,
      uState,
      isSelected,
      isHovered,
      screenFootprints[i],
      screenFootprints,
      true
    );
  }

  // Pass 1.5: De-collided per-unit Z elevation micro-tags (avoids neighboring unit discs, [CODE] circles, and OoA markers)
  const unitBodyRects: ScreenRect[] = screenFootprints.map((fp) => ({
    minX: fp.x - fp.rxPx - (fp.hasMarkers ? 6 : 3),
    maxX: fp.x + fp.rxPx + (fp.hasMarkers ? 6 : 3),
    minY: fp.y - fp.ryPx - (fp.hasMarkers ? 20 : 5),
    maxY: fp.y + fp.ryPx + 5,
    kind: "unit",
    id: fp.unitId,
  }));
  const placedUnitZRects: ScreenRect[] = [];
  for (let i = 0; i < sortedUnits.length; i++) {
    const { profile, uState } = sortedUnits[i];
    if (uState.z === 0) continue;
    const fp = screenFootprints[i];
    const isOoA = uState.flags.includes("ooa");
    const isHalvedHeight = ruleset.statusFlags.some(
      (f) => f.halvesHeight && uState.flags.includes(f.id)
    );
    const isDown = !isOoA && (uState.flags.includes("down") || isHalvedHeight);
    const zText = `z${formatSignedInches(uState.z)}`;
    ctx.save();
    ctx.font = "700 9px 'Segoe UI', system-ui, sans-serif";
    const zw = ctx.measureText(zText).width + 8;
    const zh = 14;
    const placed = placeUnitZMicroTag({
      unitId: profile.id,
      unitCenter: { x: fp.x, y: fp.y },
      rxPx: fp.rxPx,
      ryPx: fp.ryPx,
      isDown,
      pillWidth: zw,
      pillHeight: zh,
      otherUnitRects: unitBodyRects,
      placedTagRects: placedUnitZRects,
    });
    if (!placed.suppressed) {
      if (placed.dimmed) {
        ctx.globalAlpha *= placed.alpha;
      }
      ctx.fillStyle = "rgba(12, 15, 19, 0.92)";
      ctx.strokeStyle = uState.z > 0 ? "#d4a843" : "#a8825a";
      ctx.lineWidth = 1;
      roundRectPath(ctx, placed.x - zw / 2, placed.y - zh / 2, zw, zh, 4);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = uState.z > 0 ? "#f0c75e" : "#e2c39e";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(zText, placed.x, placed.y + 0.5);
      placedUnitZRects.push(placed.rect);
    }
    ctx.restore();
  }

  // Pass 2: All unit marker pips & numeric counter badges on top so no unit's ↓ DOWN pill ever occludes neighbor counters
  for (const { profile, uState } of sortedUnits) {
    const isSelected =
      selection?.kind === "unit" && selection.id === profile.id;
    const isHovered =
      rc.hovered?.kind === "unit" && rc.hovered.id === profile.id;
    drawUnitTokenMarkers(rc, ctx, profile, uState, isSelected, isHovered);
  }

  return sortedUnits;
}

/**
 * Draws a transient, zero-MatchState high-visibility locator halo, emphasized `[CODE]` rim cue,
 * and crisp dashed `anchor -> partner` tether when hovering a linked partner badge/control in the UI.
 */
export function drawHighlightedPartnerLocator(
  rc: CanvasRenderContext,
  ctx: CanvasRenderingContext2D
): void {
  const partnerId = rc.highlightedPartnerUnitId;
  if (!partnerId) return;

  const state = rc.store.getState();
  const partnerProfile =
    state.rosters.south.profiles.find((p) => p.id === partnerId) ??
    state.rosters.north.profiles.find((p) => p.id === partnerId);
  const ruleset = rc.store.getRuleset();
  const partnerU = state.units[partnerId];
  if (!partnerProfile || !isUnitOnBattlefield(partnerU, ruleset.statusFlags)) {
    return;
  }

  const resolveVisualScreen = (uid: string, u: UnitState): Point2D => {
    const vPose = rc.getVisualUnitPose
      ? rc.getVisualUnitPose(uid, { x: u.x, y: u.y, z: u.z })
      : {
          x: u.x,
          y: u.y,
          z: u.z,
          liftPx: 0,
          offsetPxX: 0,
          offsetPxY: 0,
          alpha: 1,
        };
    const baseSp = rc.worldToScreen(vPose.x, vPose.y);
    return {
      x: baseSp.x + vPose.offsetPxX,
      y: baseSp.y + vPose.offsetPxY - vPose.liftPx,
    };
  };

  const partnerScreen = resolveVisualScreen(partnerId, partnerU);
  const { rx, ry, isRound } = getBaseRadiiInches(partnerProfile.base);
  const rxPx = Math.max(5, rx * rc.pxPerInch);
  const ryPx = Math.max(5, ry * rc.pxPerInch);

  // Resolve distinct deployed, non-OoA anchor unit (explicit anchor, else active/selected unit)
  const selection = rc.store.getSelection();
  const candidateAnchorIds = [
    rc.highlightedPartnerAnchorUnitId ?? null,
    state.activeActivation?.unitId ?? null,
    selection?.kind === "unit" ? selection.id : null,
  ];
  let anchorId: string | null = null;
  for (const cand of candidateAnchorIds) {
    if (!cand || cand === partnerId) continue;
    const candU = state.units[cand];
    if (isUnitOnBattlefield(candU, ruleset.statusFlags)) {
      anchorId = cand;
      break;
    }
  }

  if (anchorId) {
    const anchorU = state.units[anchorId];
    if (anchorU) {
      const anchorScreen = resolveVisualScreen(anchorId, anchorU);
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(anchorScreen.x, anchorScreen.y);
      ctx.lineTo(partnerScreen.x, partnerScreen.y);
      ctx.setLineDash([7, 5]);
      ctx.strokeStyle = PARTNER_LOCATOR_THEME.tetherBacking;
      ctx.lineWidth = 4.6;
      ctx.lineCap = "round";
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(anchorScreen.x, anchorScreen.y);
      ctx.lineTo(partnerScreen.x, partnerScreen.y);
      ctx.setLineDash([7, 5]);
      ctx.strokeStyle = PARTNER_LOCATOR_THEME.tetherStroke;
      ctx.lineWidth = 2.2;
      ctx.stroke();
      ctx.setLineDash([]);

      // Anchor dot
      ctx.beginPath();
      ctx.arc(anchorScreen.x, anchorScreen.y, 4.2, 0, Math.PI * 2);
      ctx.fillStyle = PARTNER_LOCATOR_THEME.obsidianBacking;
      ctx.fill();
      ctx.beginPath();
      ctx.arc(anchorScreen.x, anchorScreen.y, 2.8, 0, Math.PI * 2);
      ctx.fillStyle = PARTNER_LOCATOR_THEME.tetherAccentStroke;
      ctx.fill();
      ctx.restore();
    }
  }

  // High-visibility locator halo + double contrast ring around partner token
  ctx.save();
  ctx.translate(partnerScreen.x, partnerScreen.y);
  ctx.rotate((partnerU.rot * Math.PI) / 180);

  // Soft outer glow fill
  ctx.beginPath();
  if (isRound) {
    ctx.arc(0, 0, rxPx + 10.5, 0, Math.PI * 2);
  } else {
    ctx.ellipse(0, 0, rxPx + 10.5, ryPx + 10.5, 0, 0, Math.PI * 2);
  }
  ctx.fillStyle = PARTNER_LOCATOR_THEME.haloOuterGlow;
  ctx.fill();

  // Obsidian halo backing
  ctx.beginPath();
  if (isRound) {
    ctx.arc(0, 0, rxPx + 7.2, 0, Math.PI * 2);
  } else {
    ctx.ellipse(0, 0, rxPx + 7.2, ryPx + 7.2, 0, 0, Math.PI * 2);
  }
  ctx.strokeStyle = PARTNER_LOCATOR_THEME.obsidianBacking;
  ctx.lineWidth = 5.0;
  ctx.stroke();

  // Primary bright cyan locator ring
  ctx.beginPath();
  if (isRound) {
    ctx.arc(0, 0, rxPx + 7.2, 0, Math.PI * 2);
  } else {
    ctx.ellipse(0, 0, rxPx + 7.2, ryPx + 7.2, 0, 0, Math.PI * 2);
  }
  ctx.strokeStyle = PARTNER_LOCATOR_THEME.outerRingStroke;
  ctx.lineWidth = 2.6;
  ctx.stroke();

  // Inner dashed brass/gold ring
  ctx.beginPath();
  if (isRound) {
    ctx.arc(0, 0, rxPx + 4.4, 0, Math.PI * 2);
  } else {
    ctx.ellipse(0, 0, rxPx + 4.4, ryPx + 4.4, 0, 0, Math.PI * 2);
  }
  ctx.setLineDash([5, 3]);
  ctx.strokeStyle = PARTNER_LOCATOR_THEME.innerRingStroke;
  ctx.lineWidth = 1.75;
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.restore();

  // Emphasized `[CODE]` rim cue pill
  const rimLabel = `🔗 [${partnerProfile.code}]`;
  ctx.save();
  ctx.font = "800 10.5px 'Segoe UI', system-ui, sans-serif";
  const pillW = ctx.measureText(rimLabel).width + 12;
  const pillH = 18;
  const rawX = partnerScreen.x;
  const rawY = partnerScreen.y - ryPx - 18;
  const clampedX = Math.max(
    pillW * 0.5 + 8,
    Math.min(rc.cssWidth - pillW * 0.5 - 8, rawX)
  );
  const clampedY = Math.max(
    pillH * 0.5 + 8,
    Math.min(rc.cssHeight - pillH * 0.5 - 8, rawY)
  );

  ctx.fillStyle = PARTNER_LOCATOR_THEME.rimPillBg;
  ctx.strokeStyle = PARTNER_LOCATOR_THEME.rimPillBorder;
  ctx.lineWidth = 1.5;
  roundRectPath(
    ctx,
    clampedX - pillW / 2,
    clampedY - pillH / 2,
    pillW,
    pillH,
    6
  );
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = PARTNER_LOCATOR_THEME.rimPillFg;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(rimLabel, clampedX, clampedY + 0.5);
  ctx.restore();
}

export function drawDynamicAuras(
  rc: CanvasRenderContext,
  ctx: CanvasRenderingContext2D,
  frameBadgeBoxes?: ScreenBadgeBox[]
): void {
  const mode = rc.store.getAuraMode();
  if (mode === "off") return;

  const state = rc.store.getState();
  const ruleset = rc.store.getRuleset();
  const selection = rc.store.getSelection();
  const allUnits = [
    ...state.rosters.south.profiles,
    ...state.rosters.north.profiles,
  ];
  const occupiedRects: ScreenRect[] = [
    ...getFrameActiveUnitScreenRects(rc),
    ...getFrameDzGuideLabelRects(rc),
    ...getFrameOverlayPillRects(rc),
    ...(frameBadgeBoxes ?? []).map((b) => ({
      minX: b.minX,
      maxX: b.maxX,
      minY: b.minY,
      maxY: b.maxY,
      kind: "dz_pill" as const,
      text: b.text,
    })),
  ];

  for (const profile of allUnits) {
    if (profile.auras.length === 0) continue;
    const isSelectedUnit =
      selection?.kind === "unit" && selection.id === profile.id;
    const isHoveredUnit =
      rc.hovered?.kind === "unit" && rc.hovered.id === profile.id;

    if (mode === "selected" && !isSelectedUnit && !isHoveredUnit) {
      continue;
    }

    const uState = state.units[profile.id];
    if (!uState) continue;
    if (isUnitNonBlocking(uState, ruleset.statusFlags)) continue;

    const { rx, ry, isRound } = getBaseRadiiInches(profile.base);
    const centerScreen = rc.worldToScreen(uState.x, uState.y);
    const isSouth = profile.side === "south";

    for (const aura of profile.auras) {
      if (
        aura.radiusInches <= 0 ||
        !rc.store.isAuraRadiusEnabled(aura.radiusInches)
      ) {
        continue;
      }

      const auraRxPx = (rx + aura.radiusInches) * rc.pxPerInch;
      const auraRyPx = (ry + aura.radiusInches) * rc.pxPerInch;

      ctx.save();
      ctx.translate(centerScreen.x, centerScreen.y);
      if (!isRound) {
        ctx.rotate((uState.rot * Math.PI) / 180);
      }

      ctx.beginPath();
      if (isRound) {
        ctx.arc(0, 0, auraRxPx, 0, Math.PI * 2);
      } else {
        ctx.ellipse(0, 0, auraRxPx, auraRyPx, 0, 0, Math.PI * 2);
      }

      const sideTheme = isSouth ? SIDE_TOKEN_THEME.south : SIDE_TOKEN_THEME.north;
      ctx.fillStyle = sideTheme.auraFill;
      ctx.fill();

      ctx.setLineDash([6, 5]);
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = sideTheme.auraStroke;
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.restore();

      // Viewport-clamped, de-collided aura radius badge along ring perimeter
      ctx.save();
      ctx.font = "600 10px 'Segoe UI', system-ui, sans-serif";
      const tagText = `[${profile.code}] +${aura.radiusInches}"`;
      const tw = ctx.measureText(tagText).width + 10;
      const th = 16;
      const placed = placeViewportClampedAuraRimBadge({
        circleCenter: centerScreen,
        rxPx: auraRxPx,
        ryPx: auraRyPx,
        pillWidth: tw,
        pillHeight: th,
        viewportWidth: rc.cssWidth,
        viewportHeight: rc.cssHeight,
        occupiedRects,
        insetPx: 8,
        gapPx: 4,
        meta: { kind: "aura_label", id: `${profile.id}:${aura.radiusInches}`, text: tagText },
      });
      occupiedRects.push(placed.rect);
      registerFrameOverlayPillRect(rc, placed.rect);
      frameBadgeBoxes?.push({
        minX: placed.rect.minX,
        maxX: placed.rect.maxX,
        minY: placed.rect.minY,
        maxY: placed.rect.maxY,
        text: tagText,
      });

      ctx.fillStyle = "rgba(13, 16, 20, 0.88)";
      ctx.strokeStyle = sideTheme.auraBadgeBorder;
      ctx.lineWidth = 1;
      roundRectPath(ctx, placed.x - tw / 2, placed.y - th / 2, tw, th, 8);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = sideTheme.auraBadgeFg;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(tagText, placed.x, placed.y);
      ctx.restore();
    }
  }
}

export function drawMeleeRingsUnderlay(rc: CanvasRenderContext, 
  ctx: CanvasRenderingContext2D,
  activeDrag: ActiveUnitDragVisuals | null
): void {
  const showAllMelee = rc.store.getShowMeleeRange();
  if (!showAllMelee && !activeDrag) return;

  const ruleset = rc.store.getRuleset();
  const meleeRange = ruleset.movement.meleeRangeInches;
  if (meleeRange <= 0) return;

  const footprints = rc.store.getActiveUnitFootprints();
  if (footprints.length === 0) return;

  const engagements = computeMeleeEngagements(footprints, meleeRange);
  const engagedOpposingIds = new Set<string>();
  for (const pair of engagements) {
    if (pair.opposing) {
      engagedOpposingIds.add(pair.unitAId);
      engagedOpposingIds.add(pair.unitBId);
    }
  }

  const dragId = activeDrag?.profile.id ?? null;
  const dragSide = activeDrag?.profile.side ?? null;

  for (const fp of footprints) {
    if (!showAllMelee && activeDrag) {
      if (fp.id !== dragId) {
        // While dragging, auto-highlight nearby opposing 1" melee rings
        if (fp.side === dragSide) continue;
        const distLanding = distance2D(fp.center, {
          x: activeDrag.currentState.x,
          y: activeDrag.currentState.y,
        });
        const distDesired = distance2D(fp.center, activeDrag.desiredPos);
        if (Math.min(distLanding, distDesired) > meleeRange + 4.0) {
          continue;
        }
      }
    }

    const { rx, ry, isRound } = getBaseRadiiInches(fp.base);
    const ringRxPx = (rx + meleeRange) * rc.pxPerInch;
    const ringRyPx = (ry + meleeRange) * rc.pxPerInch;
    const sp = rc.worldToScreen(fp.center.x, fp.center.y);
    const isEngaged = engagedOpposingIds.has(fp.id);

    ctx.save();
    ctx.translate(sp.x, sp.y);
    if (!isRound) {
      ctx.rotate((fp.rot * Math.PI) / 180);
    }

    ctx.beginPath();
    if (isRound) {
      ctx.arc(0, 0, ringRxPx, 0, Math.PI * 2);
    } else {
      ctx.ellipse(0, 0, ringRxPx, ringRyPx, 0, 0, Math.PI * 2);
    }

    ctx.fillStyle = isEngaged
      ? "rgba(239, 68, 68, 0.085)"
      : "rgba(245, 158, 11, 0.035)";
    ctx.fill();

    ctx.setLineDash([4, 4]);
    ctx.lineWidth = isEngaged ? 1.7 : 1.25;
    ctx.strokeStyle = isEngaged
      ? "rgba(248, 113, 113, 0.78)"
      : "rgba(245, 180, 75, 0.45)";
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();
  }
}

export function drawMeleeEngagementTethers(rc: CanvasRenderContext, 
  ctx: CanvasRenderingContext2D,
  activeDrag: ActiveUnitDragVisuals | null
): void {
  const showAllMelee = rc.store.getShowMeleeRange();
  if (!showAllMelee && !activeDrag) return;

  const meleeRange = rc.store.getRuleset().movement.meleeRangeInches;
  if (meleeRange <= 0) return;

  const footprints = rc.store.getActiveUnitFootprints();
  if (footprints.length < 2) return;

  const engagements = computeMeleeEngagements(footprints, meleeRange);
  const dragId = activeDrag?.profile.id ?? null;

  for (const pair of engagements) {
    if (!pair.opposing) continue;
    if (
      !showAllMelee &&
      pair.unitAId !== dragId &&
      pair.unitBId !== dragId
    ) {
      continue;
    }

    const pAScreen = rc.worldToScreen(pair.pointA.x, pair.pointA.y);
    const pBScreen = rc.worldToScreen(pair.pointB.x, pair.pointB.y);
    const isFlush = pair.gap3D <= 0.02;

    ctx.save();
    ctx.beginPath();
    ctx.moveTo(pAScreen.x, pAScreen.y);
    ctx.lineTo(pBScreen.x, pBScreen.y);
    ctx.strokeStyle = "rgba(10, 12, 16, 0.85)";
    ctx.lineWidth = 4.2;
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(pAScreen.x, pAScreen.y);
    ctx.lineTo(pBScreen.x, pBScreen.y);
    ctx.strokeStyle = isFlush ? "#fde047" : "#f87171";
    ctx.lineWidth = 2.2;
    ctx.stroke();

    for (const pt of [pAScreen, pBScreen]) {
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, 3.0, 0, Math.PI * 2);
      ctx.fillStyle = isFlush ? "#fde047" : "#f87171";
      ctx.fill();
    }
    ctx.restore();

    const midX = (pAScreen.x + pBScreen.x) * 0.5;
    const midY = (pAScreen.y + pBScreen.y) * 0.5;
    const badgeText = isFlush
      ? `⚔ 0.00"`
      : `⚔ ${pair.gap3D.toFixed(2)}"`;

    ctx.save();
    ctx.font = "800 9.5px 'Segoe UI', system-ui, sans-serif";
    const bw = ctx.measureText(badgeText).width + 10;
    const bh = 16;
    ctx.fillStyle = isFlush
      ? "rgba(66, 20, 24, 0.96)"
      : "rgba(44, 16, 20, 0.92)";
    ctx.strokeStyle = isFlush ? "#fde047" : "#f87171";
    ctx.lineWidth = 1.25;
    roundRectPath(ctx, midX - bw / 2, midY - bh / 2, bw, bh, 8);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = isFlush ? "#fef08a" : "#fecaca";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(badgeText, midX, midY + 0.5);
    ctx.restore();
  }
}

export function drawUnderDeckUnitCues(rc: CanvasRenderContext, 
  ctx: CanvasRenderingContext2D,
  sortedUnits: ReadonlyArray<{
    profile: UnitProfile;
    uState: UnitState;
    idx: number;
  }>,
  selection: EntitySelection,
  activeDragVisuals: ActiveUnitDragVisuals | null = null,
  sharedPlacedBoxes?: ScreenBadgeBox[]
): void {
  const state = rc.store.getState();
  if (state.terrain.length === 0 || sortedUnits.length === 0) return;
  const placedBoxes = sharedPlacedBoxes ?? [];

  for (const { profile, uState } of sortedUnits) {
    if (uState.flags.includes("ooa")) continue;
    const overhangDeck = isUnitUnderOverhangingDeck(
      { x: uState.x, y: uState.y },
      uState.z,
      state.terrain
    );
    if (!overhangDeck) continue;

    const isSelected =
      selection?.kind === "unit" && selection.id === profile.id;
    const isHovered =
      rc.hovered?.kind === "unit" && rc.hovered.id === profile.id;
    const sp = rc.worldToScreen(uState.x, uState.y);
    const { rx, ry, isRound } = getBaseRadiiInches(profile.base);
    const rxPx = Math.max(5, rx * rc.pxPerInch);
    const ryPx = Math.max(5, ry * rc.pxPerInch);

    // Check if an upper-deck unit overlaps this under-deck unit in 2D
    const coveredByUpperUnit = sortedUnits.some(
      (other) =>
        other.profile.id !== profile.id &&
        !other.uState.flags.includes("ooa") &&
        other.uState.z > uState.z + 0.25 &&
        distance2D(
          { x: uState.x, y: uState.y },
          { x: other.uState.x, y: other.uState.y }
        ) <=
          Math.max(rx, ry) + 1.0
    );

    ctx.save();
    ctx.translate(sp.x, sp.y);
    ctx.rotate((uState.rot * Math.PI) / 180);

    // Dashed X-Ray ghost ring around base perimeter so token is unmistakable under bridges/overhangs
    ctx.beginPath();
    if (isRound) {
      ctx.arc(0, 0, rxPx + 2.5, 0, Math.PI * 2);
    } else {
      ctx.ellipse(0, 0, rxPx + 2.5, ryPx + 2.5, 0, 0, Math.PI * 2);
    }
    ctx.setLineDash([4, 3]);
    ctx.lineWidth = isSelected ? 2.4 : 1.75;
    ctx.strokeStyle = isSelected
      ? "#ffe07d"
      : isHovered
      ? "#7dd3fc"
      : "rgba(56, 189, 248, 0.88)";
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();

    // Suppress token underpass pill during an active drag of this unit (drag ruler pill already prints `⬇ Under Z 0"`)
    const isActivelyDraggingThisUnit =
      activeDragVisuals?.profile.id === profile.id;
    if (
      !isActivelyDraggingThisUnit &&
      (rc.pxPerInch >= 11 || coveredByUpperUnit || isSelected)
    ) {
      const tag = coveredByUpperUnit
        ? `⬇ ${profile.code} Z ${formatSignedInches(uState.z)}`
        : `⬇ UNDER Z ${formatSignedInches(uState.z)}`;
      ctx.save();
      ctx.font = "800 8.5px 'Segoe UI', system-ui, sans-serif";
      const tw = ctx.measureText(tag).width + 8;
      const bottomOffset = uState.flags.includes("down") ? 24 : 11;
      const badgeX = coveredByUpperUnit ? sp.x + rxPx + tw * 0.5 + 5 : sp.x;
      const badgeY = coveredByUpperUnit
        ? sp.y - 2
        : sp.y + ryPx + bottomOffset;
      const placed =
        placeNonOverlappingXRayBadge({
          cx: badgeX,
          cy: badgeY,
          width: tw,
          height: 13,
          text: tag,
          placedBoxes,
          normalDir: { x: 0, y: 1 },
          tangentDir: { x: 1, y: 0 },
          inwardStepsPx: [
            15,
            -2 * (ryPx + bottomOffset),
            30,
            -2 * (ryPx + bottomOffset) - 15,
          ],
        }) ?? { x: badgeX, y: badgeY };
      ctx.fillStyle = "rgba(8, 22, 34, 0.92)";
      ctx.strokeStyle = isSelected ? "#ffe07d" : "#38bdf8";
      ctx.lineWidth = 1.1;
      roundRectPath(ctx, placed.x - tw / 2, placed.y - 6.5, tw, 13, 4);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = isSelected ? "#fef08a" : "#bae6fd";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(tag, placed.x, placed.y + 0.5);
      ctx.restore();
    }
  }
}

export function drawUnitTokenBodyAndStatuses(
  rc: CanvasRenderContext,
  ctx: CanvasRenderingContext2D,
  profile: UnitProfile,
  uState: UnitState,
  isSelected: boolean,
  isHovered: boolean,
  selfFootprint?: UnitScreenFootprintInfo,
  allFootprints?: readonly UnitScreenFootprintInfo[],
  deferZTag = false
): void {
  const vPose = rc.getVisualUnitPose
    ? rc.getVisualUnitPose(profile.id, {
        x: uState.x,
        y: uState.y,
        z: uState.z,
      })
    : {
        x: uState.x,
        y: uState.y,
        z: uState.z,
        liftPx: 0,
        offsetPxX: 0,
        offsetPxY: 0,
        alpha: 1,
      };
  const baseSp = rc.worldToScreen(vPose.x, vPose.y);
  const sp = {
    x: baseSp.x + vPose.offsetPxX,
    y: baseSp.y + vPose.offsetPxY - vPose.liftPx,
  };
  const { rx, ry, isRound } = getBaseRadiiInches(profile.base);
  const rxPx = Math.max(4, rx * rc.pxPerInch);
  const ryPx = Math.max(4, ry * rc.pxPerInch);
  const isSouth = profile.side === "south";

  const ruleset = rc.store.getRuleset();
  const state = rc.store.getState();
  const selection = rc.store.getSelection();

  const isOoA = uState.flags.includes("ooa");
  const isActivated = uState.flags.includes("activated");
  const isHalvedHeight = ruleset.statusFlags.some(
    (f) => f.halvesHeight && uState.flags.includes(f.id)
  );
  const isDown = uState.flags.includes("down") || isHalvedHeight;
  const isActiveTurnUnit = state.activeActivation?.unitId === profile.id;
  const isCoActivePartnerUnit = Boolean(
    state.activeActivation?.fireteamPartnerId === profile.id &&
      !isActiveTurnUnit &&
      !isOoA &&
      !isActivated
  );
  const extraFlags = uState.flags.filter((fid) => {
    if (fid === "ooa" || fid === "activated" || fid === "down") return false;
    const def = ruleset.statusFlags.find((f) => f.id === fid);
    if (def?.halvesHeight) return false;
    return true;
  });

  const combatTargeting = rc.store.getCombatTargeting();
  const xrayActive = rc.store.isXRayActive();
  const isActivelyDragged = Boolean(
    rc.dragState?.kind === "unit" && rc.dragState.unitId === profile.id
  );
  const isHoveredCombatTarget = Boolean(
    combatTargeting &&
      (isHovered || combatTargeting.lockedTargetUnitId === profile.id)
  );
  const xrayStyle = computeXRayElevatedUnitVisualStyle({
    xrayActive,
    unitZ: uState.z,
    isActivelyDragged,
    isHoveredCombatTarget,
    isHoveredUnit: isHovered,
    isStandingOnTopSurface: isUnitStandingOnTopSurface(
      { x: uState.x, y: uState.y },
      uState.z,
      state.terrain
    ),
  });
  const underDeckStyle = computeUnderDeckUnitVisualStyle({
    xrayActive,
    isUnderOverhangingDeck: Boolean(
      !isOoA &&
        isUnitUnderOverhangingDeck(
          { x: uState.x, y: uState.y },
          uState.z,
          state.terrain
        )
    ),
    isActivelyDragged,
    isHoveredOrTargeted: isHovered || isHoveredCombatTarget,
  });

  ctx.save();
  if (vPose.alpha < 1) {
    ctx.globalAlpha *= Math.max(0, vPose.alpha);
  }
  if (xrayStyle.blurred) {
    ctx.globalAlpha *= xrayStyle.alphaMultiplier;
    if ("filter" in ctx) {
      ctx.filter = xrayStyle.filter;
    }
  } else if (underDeckStyle.blurred) {
    ctx.globalAlpha *= underDeckStyle.alphaMultiplier;
    if ("filter" in ctx) {
      ctx.filter = underDeckStyle.filter;
    }
  }
  ctx.translate(sp.x, sp.y);
  if (
    typeof vPose.scale === "number" &&
    Number.isFinite(vPose.scale) &&
    Math.abs(vPose.scale - 1) > 1e-3 &&
    typeof ctx.scale === "function"
  ) {
    ctx.scale(vPose.scale, vPose.scale);
  }

  // 1. Acting-unit halo + Co-Active Joint Partner ring/tether + Inspected selection / hover halo
  if (isActiveTurnUnit && !isOoA) {
    ctx.save();
    ctx.rotate((uState.rot * Math.PI) / 180);
    ctx.beginPath();
    const actPad = isSelected ? 7.5 : 4.8;
    if (isRound) {
      ctx.arc(0, 0, rxPx + actPad, 0, Math.PI * 2);
    } else {
      ctx.ellipse(0, 0, rxPx + actPad, ryPx + actPad, 0, 0, Math.PI * 2);
    }
    ctx.setLineDash([6, 3]);
    ctx.strokeStyle = SIDE_TOKEN_THEME.activeTurnHalo;
    ctx.lineWidth = 2.1;
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();
  } else if (isCoActivePartnerUnit) {
    // Draw subtle dashed tether back to the currently focused active partner
    const mainId = state.activeActivation?.unitId;
    const mainU = mainId ? state.units[mainId] : undefined;
    if (mainU && !isUnitNonBlocking(mainU, ruleset.statusFlags)) {
      const mainScreen = rc.worldToScreen(mainU.x, mainU.y);
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(mainScreen.x - sp.x, mainScreen.y - sp.y);
      ctx.setLineDash([5, 5]);
      ctx.strokeStyle = SIDE_TOKEN_THEME.coActivePartnerTetherStroke;
      ctx.lineWidth = 1.6;
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.restore();
    }
    // Draw crisp secondary co-active partner ring
    ctx.save();
    ctx.rotate((uState.rot * Math.PI) / 180);
    ctx.beginPath();
    const coPad = isSelected ? 7.2 : 5.2;
    if (isRound) {
      ctx.arc(0, 0, rxPx + coPad, 0, Math.PI * 2);
    } else {
      ctx.ellipse(0, 0, rxPx + coPad, ryPx + coPad, 0, 0, Math.PI * 2);
    }
    ctx.setLineDash([4, 3]);
    ctx.strokeStyle = SIDE_TOKEN_THEME.coActivePartnerRingStroke;
    ctx.lineWidth = 2.2;
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();
  }

  if (isSelected || isHovered) {
    ctx.save();
    ctx.rotate((uState.rot * Math.PI) / 180);
    ctx.beginPath();
    if (isRound) {
      ctx.arc(0, 0, rxPx + 4.5, 0, Math.PI * 2);
    } else {
      ctx.ellipse(0, 0, rxPx + 4.5, ryPx + 4.5, 0, 0, Math.PI * 2);
    }
    ctx.strokeStyle = isSelected
      ? SIDE_TOKEN_THEME.selectionHalo
      : SIDE_TOKEN_THEME.hoverHalo;
    ctx.lineWidth = isSelected ? 2.6 : 1.8;
    ctx.stroke();
    ctx.restore();
  }

  // 2. Rotated base body & facing notch (dimmed to 35% when OoA, or 76% + cool overhead shadow tint when under a deck in Normal view)
  ctx.save();
  if (isOoA) {
    ctx.globalAlpha *= 0.35;
  } else if (underDeckStyle.isUnderDeckShaded) {
    ctx.globalAlpha *= underDeckStyle.discAlphaMultiplier;
  }
  ctx.rotate((uState.rot * Math.PI) / 180);

  // Shadow + Base Fill
  ctx.save();
  ctx.shadowColor = "rgba(0, 0, 0, 0.65)";
  ctx.shadowBlur = 7;
  ctx.shadowOffsetY = 2;
  ctx.beginPath();
  if (isRound) {
    ctx.arc(0, 0, rxPx, 0, Math.PI * 2);
  } else {
    ctx.ellipse(0, 0, rxPx, ryPx, 0, 0, Math.PI * 2);
  }
  const baseGrad = ctx.createRadialGradient(
    0,
    -ryPx * 0.25,
    Math.min(rxPx, ryPx) * 0.1,
    0,
    0,
    Math.max(rxPx, ryPx)
  );
  const sideTheme = isSouth ? SIDE_TOKEN_THEME.south : SIDE_TOKEN_THEME.north;
  baseGrad.addColorStop(0, sideTheme.baseGradInner);
  baseGrad.addColorStop(1, sideTheme.baseGradOuter);
  ctx.fillStyle = baseGrad;
  ctx.fill();
  ctx.restore();

  if (underDeckStyle.coolShadowOverlayAlpha > 0) {
    ctx.save();
    ctx.beginPath();
    if (isRound) {
      ctx.arc(0, 0, rxPx, 0, Math.PI * 2);
    } else {
      ctx.ellipse(0, 0, rxPx, ryPx, 0, 0, Math.PI * 2);
    }
    ctx.fillStyle = `rgba(10, 22, 38, ${underDeckStyle.coolShadowOverlayAlpha})`;
    ctx.fill();
    ctx.restore();
  }

  // Metallic base rim
  ctx.beginPath();
  if (isRound) {
    ctx.arc(0, 0, rxPx, 0, Math.PI * 2);
  } else {
    ctx.ellipse(0, 0, rxPx, ryPx, 0, 0, Math.PI * 2);
  }
  ctx.lineWidth = Math.max(1.8, Math.min(3, rxPx * 0.14));
  ctx.strokeStyle = sideTheme.rimStroke;
  ctx.stroke();

  // M7F.3 On-Token Hit-Flash & Bright Rim Flare (~260ms peak-to-fade after projectile arrival)
  if (vPose.hitFlashAlpha && vPose.hitFlashAlpha > 0.01 && !isOoA) {
    const toneKey = vPose.hitFlashTone ?? "white";
    const flashFill = GRIMDARK_FX_THEME.hitFlashFill[toneKey];
    const flashRim = GRIMDARK_FX_THEME.hitFlashRim[toneKey];
    ctx.save();
    ctx.beginPath();
    if (isRound) {
      ctx.arc(0, 0, rxPx, 0, Math.PI * 2);
    } else {
      ctx.ellipse(0, 0, rxPx, ryPx, 0, 0, Math.PI * 2);
    }
    ctx.globalAlpha = 0.65 * vPose.hitFlashAlpha;
    ctx.fillStyle = flashFill;
    ctx.fill();

    // High-contrast rim flare outside base rim
    ctx.beginPath();
    if (isRound) {
      ctx.arc(0, 0, rxPx + 1.5, 0, Math.PI * 2);
    } else {
      ctx.ellipse(0, 0, rxPx + 1.5, ryPx + 1.5, 0, 0, Math.PI * 2);
    }
    ctx.globalAlpha = 0.96 * vPose.hitFlashAlpha;
    ctx.strokeStyle = flashRim;
    ctx.lineWidth = 3.2;
    ctx.stroke();
    ctx.restore();
  }

  // Cracked-iron fracture accent around base rim when `tough_spent` is active
  if (uState.flags.includes("tough_spent") && !isOoA) {
    ctx.save();
    const crackAngles = [-0.68, 0.72, 2.38, -2.35];
    for (const ang of crackAngles) {
      const cosA = Math.cos(ang);
      const sinA = Math.sin(ang);
      const rOuterX = rxPx + 1.5;
      const rOuterY = ryPx + 1.5;
      const rMidX = Math.max(2, rxPx - 2.6);
      const rMidY = Math.max(2, ryPx - 2.6);
      const rInX = Math.max(1, rxPx - 5.2);
      const rInY = Math.max(1, ryPx - 5.2);

      ctx.beginPath();
      ctx.moveTo(cosA * rOuterX, sinA * rOuterY);
      ctx.lineTo(
        Math.cos(ang + 0.11) * rMidX,
        Math.sin(ang + 0.11) * rMidY
      );
      ctx.lineTo(
        Math.cos(ang - 0.08) * rInX,
        Math.sin(ang - 0.08) * rInY
      );
      ctx.strokeStyle = "#080a0d";
      ctx.lineWidth = 2.6;
      ctx.stroke();

      ctx.strokeStyle = "#e2e8f0";
      ctx.lineWidth = 1.15;
      ctx.stroke();
    }
    ctx.restore();
  }

  // Dashed amber inner ring when Down / halved silhouette height
  if (isDown && !isOoA) {
    ctx.save();
    ctx.setLineDash([4, 3]);
    ctx.beginPath();
    const inRx = Math.max(2, rxPx - 3.0);
    const inRy = Math.max(2, ryPx - 3.0);
    if (isRound) {
      ctx.arc(0, 0, inRx, 0, Math.PI * 2);
    } else {
      ctx.ellipse(0, 0, inRx, inRy, 0, 0, Math.PI * 2);
    }
    ctx.strokeStyle = SIDE_TOKEN_THEME.downRingStroke;
    ctx.lineWidth = 1.8;
    ctx.stroke();
    ctx.restore();
  }

  // Clear Directional Facing Notch / Chevron at forward edge (screen -Y at rot=0)
  const notchHalfW = Math.max(3.5, Math.min(8, rxPx * 0.36));
  const notchTipY = -(ryPx + Math.max(3.5, ryPx * 0.22));
  const notchBaseY = -(ryPx - Math.max(2, ryPx * 0.14));

  ctx.beginPath();
  ctx.moveTo(0, notchTipY);
  ctx.lineTo(notchHalfW, notchBaseY);
  ctx.lineTo(-notchHalfW, notchBaseY);
  ctx.closePath();
  ctx.fillStyle = sideTheme.facingNotchFill;
  ctx.fill();
  ctx.lineWidth = 1;
  ctx.strokeStyle = "#111317";
  ctx.stroke();

  ctx.restore(); // Restore rotation & OoA alpha

  // Precompute neighbor-aware ↓ DOWN placement so code label shifts upward cleanly if tucked
  const downBadgeText = "⬇ DOWN";
  let downPlacement: DownBadgePlacement | null = null;
  if (isDown && !isOoA) {
    ctx.save();
    ctx.font = "900 8.8px 'Segoe UI', system-ui, sans-serif";
    const dw = Math.ceil(ctx.measureText(downBadgeText).width) + 10;
    ctx.restore();
    const fp: UnitScreenFootprintInfo = selfFootprint ?? {
      unitId: profile.id,
      x: sp.x,
      y: sp.y,
      rxPx,
      ryPx,
      hasMarkers: ruleset.markerTypes.some(
        (def) => (uState.markers[def.id] ?? 0) > 0
      ),
      isOoA,
    };
    downPlacement = computeDownBadgePlacement(fp, allFootprints ?? [], dw);
  }

  // 3. Upright Unit Code Label (dimmed when OoA; shifts slightly upward when ↓ DOWN is tucked inside disc)
  ctx.save();
  if (isOoA) {
    ctx.globalAlpha = 0.42;
  }
  const fontSize = Math.max(9, Math.min(13, Math.round(rxPx * 0.72)));
  ctx.font = `700 ${fontSize}px 'Segoe UI', system-ui, sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillStyle = SIDE_TOKEN_THEME.codeLabelFill;
  ctx.shadowColor = "rgba(0, 0, 0, 0.85)";
  ctx.shadowBlur = 3;
  ctx.fillText(
    profile.code,
    0,
    isOoA ? 6 : downPlacement ? downPlacement.codeOffsetY : 0.5
  );
  ctx.restore();

  // 4. Out of Action Skull & Crossed-X Overlay (high contrast over dimmed 35% token)
  if (isOoA) {
    ctx.save();
    ctx.globalAlpha = 0.9;
    const xSpan = Math.max(6, Math.min(rxPx, ryPx) * 0.65);
    ctx.beginPath();
    ctx.moveTo(-xSpan, -xSpan);
    ctx.lineTo(xSpan, xSpan);
    ctx.moveTo(xSpan, -xSpan);
    ctx.lineTo(-xSpan, xSpan);
    ctx.strokeStyle = BOARD_MAT_THEME.voidInk;
    ctx.lineWidth = 4.2;
    ctx.lineCap = "round";
    ctx.stroke();

    ctx.strokeStyle = SIDE_TOKEN_THEME.ooaCrossStroke;
    ctx.lineWidth = 2.2;
    ctx.stroke();

    ctx.font = `${Math.max(10, Math.round(rxPx * 0.75))}px 'Segoe UI Emoji', 'Segoe UI Symbol', sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillStyle = "#f5f0e6";
    ctx.fillText("☠", 0, -2);
    ctx.restore();
  }

  // 6. Active Status Flag Seals (`Activated ✓`, `Deferred ⏳`, high-contrast `⬇ DOWN`, `TOUGH`/secondary)
  const isDeferred = uState.flags.includes("deferred");

  if (isActiveTurnUnit && !isOoA) {
    const ax = rxPx * 0.78;
    const ay = -ryPx * 0.72;
    ctx.save();
    ctx.beginPath();
    ctx.arc(ax, ay, 6.6, 0, Math.PI * 2);
    ctx.fillStyle = "#3f2e08";
    ctx.fill();
    ctx.lineWidth = 1.6;
    ctx.strokeStyle = "#f0c75e";
    ctx.stroke();
    ctx.fillStyle = "#fde68a";
    ctx.font = "800 9px 'Segoe UI', system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("▶", ax + 0.5, ay + 0.5);
    ctx.restore();
  } else if (isActivated && !isOoA) {
    const ax = rxPx * 0.78;
    const ay = -ryPx * 0.72;
    ctx.save();
    ctx.beginPath();
    ctx.arc(ax, ay, 6.2, 0, Math.PI * 2);
    ctx.fillStyle = "#10382e";
    ctx.fill();
    ctx.lineWidth = 1.4;
    ctx.strokeStyle = "#34d399";
    ctx.stroke();
    ctx.fillStyle = "#a7f3d0";
    ctx.font = "800 9px 'Segoe UI', system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("✓", ax, ay + 0.5);
    ctx.restore();
  } else if (isDeferred && !isOoA) {
    const ax = rxPx * 0.78;
    const ay = -ryPx * 0.72;
    ctx.save();
    ctx.beginPath();
    ctx.arc(ax, ay, 6.6, 0, Math.PI * 2);
    ctx.fillStyle = "#2b163d";
    ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = "#d8b4fe";
    ctx.stroke();
    ctx.fillStyle = "#f3e8ff";
    ctx.font = "700 8.5px 'Segoe UI Emoji', 'Segoe UI', sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("⏳", ax, ay + 0.5);
    ctx.restore();
  }

  if (isDown && !isOoA && downPlacement) {
    const dy = downPlacement.dy;
    const dText = downBadgeText;
    ctx.save();
    ctx.translate(0, dy);
    ctx.font = downPlacement.tucked
      ? "900 8px 'Segoe UI', system-ui, sans-serif"
      : "900 8.8px 'Segoe UI', system-ui, sans-serif";
    const dw = Math.ceil(ctx.measureText(dText).width) + (downPlacement.tucked ? 8 : 10);
    const dh = downPlacement.height;

    // High-contrast obsidian halo so the badge pops over dark terrain, mud, and adjacent bases
    roundRectPath(ctx, -dw / 2, -dh / 2, dw, dh, 4);
    ctx.strokeStyle = "rgba(5, 7, 10, 0.96)";
    ctx.lineWidth = 3.2;
    ctx.stroke();

    const downGrad = ctx.createLinearGradient(0, -dh / 2, 0, dh / 2);
    downGrad.addColorStop(0, "#fbbf24");
    downGrad.addColorStop(1, "#d97706");
    ctx.fillStyle = downGrad;
    ctx.fill();

    ctx.strokeStyle = "#fef08a";
    ctx.lineWidth = 1.15;
    ctx.stroke();

    ctx.fillStyle = "#170d02";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(dText, 0, 0.5);
    ctx.restore();
  }

  const filteredExtraFlags = extraFlags.filter((fid) => fid !== "deferred");
  if (filteredExtraFlags.length > 0 && !isOoA) {
    const hasToughSpent = filteredExtraFlags.includes("tough_spent");
    const shortTags = filteredExtraFlags
      .map((fid) => {
        if (fid === "shaken") return "SHK";
        if (fid === "tough_spent") return "⚡TGH";
        const def = ruleset.statusFlags.find((f) => f.id === fid);
        return (def?.label ?? fid).slice(0, 3).toUpperCase();
      })
      .join("•");
    const fx = -rxPx * 0.78;
    const fy = ryPx * 0.72;
    ctx.save();
    ctx.font = "800 8px 'Segoe UI', system-ui, sans-serif";
    const fw = ctx.measureText(shortTags).width + 7;
    ctx.fillStyle = hasToughSpent
      ? "rgba(46, 18, 22, 0.94)"
      : "rgba(24, 28, 36, 0.92)";
    ctx.strokeStyle = hasToughSpent ? "#fca5a5" : "#94a3b8";
    ctx.lineWidth = 1.1;
    roundRectPath(ctx, fx - fw / 2, fy - 6.5, fw, 13, 3.5);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = hasToughSpent ? "#fee2e2" : "#e2e8f0";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(shortTags, fx, fy + 0.5);
    ctx.restore();
  }

  // 7. Carried Scenario Marker Tether Badge (cleanly outside left rim so never overlaps top marker pips)
  const carriedMarkers = state.scenarioMarkers.filter(
    (m) => m.carriedByUnitId === profile.id
  );
  if (carriedMarkers.length > 0) {
    const anySelected = carriedMarkers.some(
      (m) => selection?.kind === "marker" && selection.id === m.id
    );
    const first = carriedMarkers[0];
    const tagText = `⊕ ${carriedMarkers.map((m) => m.label).join(",")}`;
    ctx.save();
    ctx.font = "800 9px 'Segoe UI', system-ui, sans-serif";
    const cw = ctx.measureText(tagText).width + 8;
    const cx = -(rxPx + cw / 2 + 4);
    const cy = 0;
    ctx.fillStyle =
      first.controlledBy === "south"
        ? "rgba(22, 82, 96, 0.95)"
        : first.controlledBy === "north"
        ? "rgba(116, 26, 36, 0.95)"
        : "rgba(44, 36, 20, 0.95)";
    ctx.strokeStyle = anySelected ? "#ffe07d" : "#f0c75e";
    ctx.lineWidth = anySelected ? 1.8 : 1.2;
    roundRectPath(ctx, cx - cw / 2, cy - 7, cw, 14, 4);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = "#fff3c4";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(tagText, cx, cy + 0.5);
    ctx.restore();
  }

  // 7.5. Rules-Agnostic Unit Scenario Counter Pill (outside 9-o'clock left rim, clear of 12-o'clock markers & 6-o'clock DOWN)
  const unitScenarioCounter = state.scenarioState?.unitScenarioCounters?.[profile.id];
  if (unitScenarioCounter && unitScenarioCounter.count > 0) {
    const tagText = unitScenarioCounter.label;
    const isTeal = unitScenarioCounter.tone === "teal";
    ctx.save();
    ctx.font = "800 9.5px 'Segoe UI', system-ui, sans-serif";
    const cw = ctx.measureText(tagText).width + 10;
    const ch = 15;
    const cx = -(rxPx + cw / 2 + 4);
    const cy = carriedMarkers.length > 0 ? 16 : 0;
    ctx.fillStyle = isTeal
      ? "rgba(9, 42, 48, 0.95)"
      : "rgba(48, 30, 8, 0.95)";
    ctx.strokeStyle = isTeal ? "#2dd4bf" : "#f59e0b";
    ctx.lineWidth = 1.3;
    roundRectPath(ctx, cx - cw / 2, cy - ch / 2, cw, ch, 7);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = isTeal ? "#ccfbf1" : "#fde68a";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(tagText, cx, cy + 0.5);
    ctx.restore();
  }

  // 7.6. Rules-Agnostic Stowed-Unit Carrier Pill (cleanly outside left rim below carried markers/counters)
  let stowedVictimCode: string | null = null;
  for (const s of ["south", "north"] as const) {
    for (const p of state.rosters[s].profiles) {
      const su = state.units[p.id];
      if (su && su.stowedInUnitId === profile.id && !su.flags.includes("ooa")) {
        stowedVictimCode = p.code;
        break;
      }
    }
    if (stowedVictimCode) break;
  }
  if (stowedVictimCode) {
    const tagText = `🦷 [${stowedVictimCode}]`;
    ctx.save();
    ctx.font = "800 9.5px 'Segoe UI', system-ui, sans-serif";
    const cw = ctx.measureText(tagText).width + 10;
    const ch = 15;
    const cx = -(rxPx + cw / 2 + 4);
    const cy =
      carriedMarkers.length > 0 && unitScenarioCounter && unitScenarioCounter.count > 0
        ? 32
        : carriedMarkers.length > 0 || (unitScenarioCounter && unitScenarioCounter.count > 0)
        ? 16
        : 0;
    ctx.fillStyle = "rgba(62, 16, 26, 0.96)";
    ctx.strokeStyle = "#f43f5e";
    ctx.lineWidth = 1.3;
    roundRectPath(ctx, cx - cw / 2, cy - ch / 2, cw, ch, 7);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = "#ffe4e6";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(tagText, cx, cy + 0.5);
    ctx.restore();
  }

  // 8. Z elevation micro-tag if z !== 0 (skipped when rendered in Pass 1.5 de-collision pass)
  if (uState.z !== 0 && !deferZTag) {
    const zText = `z${formatSignedInches(uState.z)}`;
    ctx.save();
    ctx.font = "700 9px 'Segoe UI', system-ui, sans-serif";
    const zw = ctx.measureText(zText).width + 8;
    const zx = rxPx + zw / 2 + 4;
    const zy = ryPx * 0.45;
    ctx.fillStyle = "rgba(12, 15, 19, 0.92)";
    ctx.strokeStyle = uState.z > 0 ? "#d4a843" : "#a8825a";
    ctx.lineWidth = 1;
    roundRectPath(ctx, zx - zw / 2, zy - 7, zw, 14, 4);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = uState.z > 0 ? "#f0c75e" : "#e2c39e";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(zText, zx, zy + 0.5);
    ctx.restore();
  }

  ctx.restore();
}

/**
 * Pass-2 unit overlay: draws orbiting base-rim marker pips and numeric counter badges
 * strictly on top of all units' bases and status tags so no neighbor's status pill
 * can ever paint over any unit's marker counters.
 */
export function drawUnitTokenMarkers(
  rc: CanvasRenderContext,
  ctx: CanvasRenderingContext2D,
  profile: UnitProfile,
  uState: UnitState,
  isSelected: boolean,
  isHovered: boolean
): void {
  const ruleset = rc.store.getRuleset();
  const activeMarkers = ruleset.markerTypes
    .map((def) => ({ def, count: uState.markers[def.id] ?? 0 }))
    .filter((item) => item.count > 0);
  if (activeMarkers.length === 0) return;

  const state = rc.store.getState();
  const vPose = rc.getVisualUnitPose
    ? rc.getVisualUnitPose(profile.id, {
        x: uState.x,
        y: uState.y,
        z: uState.z,
      })
    : {
        x: uState.x,
        y: uState.y,
        z: uState.z,
        liftPx: 0,
        offsetPxX: 0,
        offsetPxY: 0,
        alpha: 1,
      };
  const baseSp = rc.worldToScreen(vPose.x, vPose.y);
  const sp = {
    x: baseSp.x + vPose.offsetPxX,
    y: baseSp.y + vPose.offsetPxY - vPose.liftPx,
  };
  const { rx, ry } = getBaseRadiiInches(profile.base);
  const rxPx = Math.max(4, rx * rc.pxPerInch);
  const ryPx = Math.max(4, ry * rc.pxPerInch);
  const isOoA = uState.flags.includes("ooa");

  const combatTargeting = rc.store.getCombatTargeting();
  const xrayActive = rc.store.isXRayActive();
  const isActivelyDragged = Boolean(
    rc.dragState?.kind === "unit" && rc.dragState.unitId === profile.id
  );
  const isHoveredCombatTarget = Boolean(
    combatTargeting &&
      (isHovered || combatTargeting.lockedTargetUnitId === profile.id)
  );
  const xrayStyle = computeXRayElevatedUnitVisualStyle({
    xrayActive,
    unitZ: uState.z,
    isActivelyDragged,
    isHoveredCombatTarget,
    isHoveredUnit: isHovered,
    isStandingOnTopSurface: isUnitStandingOnTopSurface(
      { x: uState.x, y: uState.y },
      uState.z,
      state.terrain
    ),
  });
  const underDeckStyle = computeUnderDeckUnitVisualStyle({
    xrayActive,
    isUnderOverhangingDeck: Boolean(
      !isOoA &&
        isUnitUnderOverhangingDeck(
          { x: uState.x, y: uState.y },
          uState.z,
          state.terrain
        )
    ),
    isActivelyDragged,
    isHoveredOrTargeted: isHovered || isHoveredCombatTarget,
  });

  ctx.save();
  if (vPose.alpha < 1) {
    ctx.globalAlpha *= Math.max(0, vPose.alpha);
  }
  if (xrayStyle.blurred) {
    ctx.globalAlpha *= xrayStyle.alphaMultiplier;
    if ("filter" in ctx) {
      ctx.filter = xrayStyle.filter;
    }
  } else if (underDeckStyle.blurred) {
    ctx.globalAlpha *= underDeckStyle.alphaMultiplier;
    if ("filter" in ctx) {
      ctx.filter = underDeckStyle.filter;
    }
  }
  ctx.translate(sp.x, sp.y);
  if (
    typeof vPose.scale === "number" &&
    Number.isFinite(vPose.scale) &&
    Math.abs(vPose.scale - 1) > 1e-3 &&
    typeof ctx.scale === "function"
  ) {
    ctx.scale(vPose.scale, vPose.scale);
  }

  const showIndividualRimPips = rc.pxPerInch >= 14 && !isOoA;

  if (showIndividualRimPips) {
    const pipR = Math.max(2.6, Math.min(4.2, rxPx * 0.2));
    const orbitRx = rxPx + pipR + 2.4;
    const orbitRy = ryPx + pipR + 2.4;

    // Build individual pip list grouped by marker type across upper rim arc (-90° center)
    const totalPips = activeMarkers.reduce((s, m) => s + m.count, 0);
    const groupGaps = Math.max(0, activeMarkers.length - 1);
    const maxArcRad = Math.PI * 1.32; // ~238° upper arc avoiding bottom DOWN seal
    const rawStepRad = 0.27;
    const rawGroupGapRad = 0.2;
    const neededSpan =
      Math.max(0, totalPips - 1) * rawStepRad + groupGaps * rawGroupGapRad;
    const scale = neededSpan > maxArcRad ? maxArcRad / neededSpan : 1;
    const stepRad = rawStepRad * scale;
    const gapRad = rawGroupGapRad * scale;
    const actualSpan =
      Math.max(0, totalPips - 1) * stepRad + groupGaps * gapRad;

    let cursorAngle = -Math.PI * 0.5 - actualSpan * 0.5;

    ctx.save();
    activeMarkers.forEach((group, gIdx) => {
      const isSin = group.def.id === "sin";
      const popScale =
        vPose.badgePopScaleByKind?.[group.def.id as MarkerPopKind] ?? 1;
      const isPopping = popScale > 1.02;
      const effPipR = pipR * Math.min(1.95, Math.max(1, popScale));
      for (let k = 0; k < group.count; k++) {
        const px = Math.cos(cursorAngle) * orbitRx;
        const py = Math.sin(cursorAngle) * orbitRy;

        if (isPopping) {
          ctx.beginPath();
          ctx.arc(px, py, effPipR + 2.2, 0, Math.PI * 2);
          ctx.strokeStyle = GRIMDARK_FX_THEME.contrastBacking.obsidianHalo;
          ctx.lineWidth = 3.2;
          ctx.stroke();
        }

        ctx.beginPath();
        ctx.arc(px, py, effPipR, 0, Math.PI * 2);
        ctx.fillStyle = group.def.color;
        ctx.fill();
        ctx.lineWidth = isPopping ? 2.0 : isSin ? 1.4 : 1.2;
        ctx.strokeStyle = isPopping
          ? GRIMDARK_FX_THEME.boneIvoryGlint.glint
          : isSin
          ? "#f0c75e"
          : "#0b0d10";
        ctx.stroke();

        if (k < group.count - 1) {
          cursorAngle += stepRad;
        }
      }
      if (gIdx < activeMarkers.length - 1) {
        cursorAngle += stepRad + gapRad;
      }
    });
    ctx.restore();
  }

  // Render crisp numeric count pills when zoomed out, hovered/selected, any count >= 4, or actively popping
  const hasHighCount = activeMarkers.some((m) => m.count >= 4);
  const hasAnyPop = activeMarkers.some(
    (m) => (vPose.badgePopScaleByKind?.[m.def.id as MarkerPopKind] ?? 1) > 1.02
  );
  if (!showIndividualRimPips || isHovered || isSelected || hasHighCount || hasAnyPop) {
    const pillR = 6.2;
    const stepX = 14.2;
    const startX = -((activeMarkers.length - 1) * stepX) / 2;
    const pipY = showIndividualRimPips ? -(ryPx + 15.5) : -(ryPx + 9);

    ctx.save();
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";

    activeMarkers.forEach((item, idx) => {
      const px = startX + idx * stepX;
      const popScale =
        vPose.badgePopScaleByKind?.[item.def.id as MarkerPopKind] ?? 1;
      const isPopping = popScale > 1.02;
      const effScale = Math.min(1.95, Math.max(1, popScale));

      ctx.save();
      ctx.translate(px, pipY);
      if (isPopping) {
        if (typeof ctx.scale === "function") {
          ctx.scale(effScale, effScale);
        }
        // High-contrast highlight halo ring on popping badge
        ctx.beginPath();
        ctx.arc(0, 0, pillR + 2.1, 0, Math.PI * 2);
        ctx.strokeStyle = GRIMDARK_FX_THEME.contrastBacking.obsidianHalo;
        ctx.lineWidth = 2.6;
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(0, 0, pillR + 1.4, 0, Math.PI * 2);
        ctx.strokeStyle = GRIMDARK_FX_THEME.boneIvoryGlint.glint;
        ctx.lineWidth = 1.4;
        ctx.stroke();
      }
      ctx.font = "800 9px 'Segoe UI', system-ui, sans-serif";
      ctx.beginPath();
      ctx.arc(0, 0, pillR, 0, Math.PI * 2);
      ctx.fillStyle = item.def.color;
      ctx.fill();
      ctx.lineWidth = isPopping ? 1.6 : item.def.id === "sin" ? 1.4 : 1.3;
      ctx.strokeStyle = isPopping
        ? GRIMDARK_FX_THEME.boneIvoryGlint.glint
        : item.def.id === "sin"
        ? "#f0c75e"
        : "#0b0d10";
      ctx.stroke();

      ctx.fillStyle = "#ffffff";
      ctx.fillText(`${item.count}`, 0, 0.5);
      ctx.restore();
    });
    ctx.restore();
  }

  ctx.restore();
}

export function drawMovementAndThreatContours(rc: CanvasRenderContext, 
  ctx: CanvasRenderingContext2D,
  activeDrag: ActiveUnitDragVisuals | null,
  occupiedRects?: ScreenRect[]
): void {
  const getSpec = rc.callbacks.getUnitOverlaySpec;
  if (!getSpec) return;

  const state = rc.store.getState();
  if (
    rc.store.getCombatTargeting() ||
    state.pendingReaction ||
    hasPendingInterrupt(state)
  ) {
    return;
  }
  const ruleset = rc.store.getRuleset();
  const selection = rc.store.getSelection();

  const drawBaseRing = (
    profile: UnitProfile,
    center: Point2D,
    rotDeg: number,
    radiusInches: number,
    fillStyle: string,
    strokeStyle: string,
    lineWidth: number,
    dash: number[],
    badgeText: string | undefined,
    badgeAnchor: "top" | "bottom",
    badgeFg: string
  ) => {
    if (radiusInches <= 0) return;
    const { rx, ry, isRound } = getBaseRadiiInches(profile.base);
    const ringRxPx = (rx + radiusInches) * rc.pxPerInch;
    const ringRyPx = (ry + radiusInches) * rc.pxPerInch;
    const sp = rc.worldToScreen(center.x, center.y);

    ctx.save();
    ctx.translate(sp.x, sp.y);
    if (!isRound) {
      ctx.rotate((rotDeg * Math.PI) / 180);
    }
    ctx.beginPath();
    if (isRound) {
      ctx.arc(0, 0, ringRxPx, 0, Math.PI * 2);
    } else {
      ctx.ellipse(0, 0, ringRxPx, ringRyPx, 0, 0, Math.PI * 2);
    }
    ctx.fillStyle = fillStyle;
    ctx.fill();
    ctx.setLineDash(dash);
    ctx.lineWidth = lineWidth;
    ctx.strokeStyle = strokeStyle;
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();

    if (badgeText) {
      const tagY =
        badgeAnchor === "top" ? sp.y - ringRyPx : sp.y + ringRyPx;
      ctx.save();
      ctx.font = "700 9.5px 'Segoe UI', system-ui, sans-serif";
      const tw = ctx.measureText(badgeText).width + 10;
      const th = 15;
      ctx.fillStyle = "rgba(11, 14, 18, 0.88)";
      ctx.strokeStyle = strokeStyle;
      ctx.lineWidth = 1.1;
      roundRectPath(ctx, sp.x - tw / 2, tagY - th / 2, tw, th, 7);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = badgeFg;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(badgeText, sp.x, tagY + 0.5);
      ctx.restore();
      const ringRect = makeCenteredScreenRect(sp.x, tagY, tw, th, {
        kind: "ring_label",
        text: badgeText,
      });
      registerFrameRingLabelRect(rc, ringRect);
      occupiedRects?.push(ringRect);
    }
  };

  // 1. Selected / Activating Unit Two-Tone Move & Move+Dash Contours
  const hoveredUnitId = rc.hovered?.kind === "unit" ? rc.hovered.id : null;
  const suppressBotContours = shouldSuppressActiveBotHumanOverlays(
    state,
    rc.store.getRefereeOverride(),
    hoveredUnitId
  );
  if (suppressBotContours && !hoveredUnitId) {
    return;
  }
  const focalUnitId = suppressBotContours
    ? hoveredUnitId
    : state.activeActivation?.unitId ??
      (selection?.kind === "unit" ? selection.id : null);

  if (focalUnitId) {
    const profile = rc.store.findUnitProfile(focalUnitId);
    const uState = state.units[focalUnitId];
    if (
      profile &&
      isUnitOnBattlefield(uState, ruleset.statusFlags)
    ) {
      const spec = getSpec(focalUnitId);
      const anchorPos =
        activeDrag && activeDrag.profile.id === focalUnitId
          ? activeDrag.startPos
          : { x: uState.x, y: uState.y };
      const anchorRot =
        activeDrag && activeDrag.profile.id === focalUnitId
          ? activeDrag.startRot
          : uState.rot;

      if (spec) {
        if (spec.outerDashRadiusInches && spec.outerDashRadiusInches > 0) {
          drawBaseRing(
            profile,
            anchorPos,
            anchorRot,
            spec.outerDashRadiusInches,
            LOS_AND_RING_THEME.rings.dash.fill,
            LOS_AND_RING_THEME.rings.dash.stroke,
            1.45,
            [7, 5],
            spec.outerDashLabel,
            "bottom",
            LOS_AND_RING_THEME.rings.dash.fg
          );
        }
        if (
          !rc.movementContourCache &&
          spec.innerMoveRadiusInches &&
          spec.innerMoveRadiusInches > 0
        ) {
          const tone = spec.innerMoveTone ?? "move";
          const ringTheme = LOS_AND_RING_THEME.rings[tone];
          const stroke = ringTheme.staticStroke;
          const fill = ringTheme.staticFill;
          const fg = ringTheme.fg;

          drawBaseRing(
            profile,
            anchorPos,
            anchorRot,
            spec.innerMoveRadiusInches,
            fill,
            stroke,
            1.9,
            [],
            spec.innerMoveLabel,
            "top",
            fg
          );
        }
      }
    }
  }
}

/**
 * Draws subtle Cover-Hug arcs & miniature shield pips along any adjacent qualifying terrain
 * piece within `coverContactToleranceInches` (`0.5"`):
 * - During unit drag/move: highlights every qualifying terrain wall/parapet within `0.5"` so
 *   the player knows before releasing that the unit can claim Cover from that piece.
 * - During Combat Targeting / LoS hover: shows shield pips on the target's adjacent walls,
 *   glowing bright amber-emerald when that wall actively blocks/grants Cover against the current
 *   sightline, and muted brass-slate when flanked.
 */
export function drawCoverHugFeedback(rc: CanvasRenderContext, 
  ctx: CanvasRenderingContext2D,
  activeDragVisuals: ActiveUnitDragVisuals | null
): void {
  const state = rc.store.getState();
  if (state.terrain.length === 0) return;
  const ruleset = rc.store.getRuleset();
  const tol =
    ruleset.los?.coverContactToleranceInches ??
    ruleset.los?.coverContactEpsilonInches ??
    0.5;
  const minH = ruleset.los?.coverMinHeightInches ?? 0.5;
  const infTags = ruleset.los?.infiniteHeightTags;

  interface CoverHugSubject {
    profile: UnitProfile;
    pos: UnitState;
    observerProfile?: UnitProfile;
    observerState?: UnitState;
  }

  const subjects: CoverHugSubject[] = [];

  if (activeDragVisuals) {
    subjects.push({
      profile: activeDragVisuals.profile,
      pos: activeDragVisuals.currentState,
    });
  } else if (state.scenarioState?.phase === "deployment") {
    // During Deployment, show live directional Cover indicators on all already-deployed units
    for (const sideKey of ["south", "north"] as const) {
      for (const prof of state.rosters[sideKey].profiles) {
        const u = state.units[prof.id];
        if (!u || isUnitNonBlocking(u, ruleset.statusFlags)) continue;
        subjects.push({
          profile: prof,
          pos: u,
        });
      }
    }
  } else {
    const ct = rc.store.getCombatTargeting();
    if (ct) {
      const obsProf = rc.store.findUnitProfile(ct.attackerId);
      const obsState = state.units[ct.attackerId];
      const candTargetId =
        ct.lockedTargetUnitId ??
        (rc.hovered?.kind === "unit" && rc.hovered.id !== ct.attackerId
          ? rc.hovered.id
          : null);
      if (candTargetId) {
        const tgtProf = rc.store.findUnitProfile(candTargetId);
        const tgtState = state.units[candTargetId];
        if (tgtProf && tgtState && !isUnitNonBlocking(tgtState, ruleset.statusFlags)) {
          subjects.push({
            profile: tgtProf,
            pos: tgtState,
            observerProfile: obsProf,
            observerState: obsState,
          });
        }
      }
    } else {
      const losPair = rc.store.getLoSPair();
      if (losPair) {
        const obsProf = rc.store.findUnitProfile(losPair.observerId);
        const obsState = state.units[losPair.observerId];
        const tgtProf = rc.store.findUnitProfile(losPair.targetId);
        const tgtState = state.units[losPair.targetId];
        if (tgtProf && tgtState && !isUnitNonBlocking(tgtState, ruleset.statusFlags)) {
          subjects.push({
            profile: tgtProf,
            pos: tgtState,
            observerProfile: obsProf,
            observerState: obsState,
          });
        }
      }
    }
  }

  if (subjects.length === 0) return;

  for (const subj of subjects) {
    const contacts = computeUnitCoverHugContacts({
      unitProfile: subj.profile,
      unitPos: subj.pos,
      terrain: state.terrain,
      contactToleranceInches: tol,
      minHeightInches: minH,
      infiniteHeightTags: infTags,
    });
    if (contacts.length === 0) continue;

    let activeCoverTerrainId: string | null = null;
    const hasObserver = Boolean(subj.observerProfile && subj.observerState);
    if (subj.observerProfile && subj.observerState) {
      const cov = evaluateTargetCover25D({
        observerProfile: subj.observerProfile,
        observerState: subj.observerState,
        targetProfile: subj.profile,
        targetState: subj.pos,
        terrain: state.terrain,
        statusFlags: ruleset.statusFlags,
        allowDugIn: false,
        contactToleranceInches: tol,
        minHeightInches: minH,
        infiniteHeightTags: infTags,
      });
      if (cov.hasCover && cov.terrainId) {
        activeCoverTerrainId = cov.terrainId;
      }
    }

    const { rx, ry } = getBaseRadiiInches(subj.profile.base);
    const centerSc = rc.worldToScreen(subj.pos.x, subj.pos.y);

    for (const c of contacts) {
      const isGrantingAgainstRay =
        !hasObserver ||
        (activeCoverTerrainId !== null &&
          (activeCoverTerrainId === c.terrainId ||
            Boolean(c.mergedTerrainIds?.includes(activeCoverTerrainId))));
      const primaryStroke = !hasObserver
        ? LOS_AND_RING_THEME.coverHug.neutralStroke
        : isGrantingAgainstRay
        ? LOS_AND_RING_THEME.coverHug.activeStroke
        : LOS_AND_RING_THEME.coverHug.flankedStroke;
      const glowStroke = !hasObserver
        ? LOS_AND_RING_THEME.coverHug.neutralGlow
        : isGrantingAgainstRay
        ? LOS_AND_RING_THEME.coverHug.activeGlow
        : LOS_AND_RING_THEME.coverHug.flankedGlow;

      const terrSc = rc.worldToScreen(
        c.terrainEdgePoint.x,
        c.terrainEdgePoint.y
      );
      const baseSc = rc.worldToScreen(c.baseEdgePoint.x, c.baseEdgePoint.y);

      // Screen-space angle from unit center toward terrain contact (note Y-flip!)
      const screenAngle = Math.atan2(
        terrSc.y - centerSc.y,
        terrSc.x - centerSc.x
      );
      const avgRadPx = ((rx + ry) * 0.5) * rc.pxPerInch + 4;

      ctx.save();
      // 1. Subtle Cover-Hug Arc along the base rim facing the wall
      ctx.beginPath();
      ctx.arc(
        centerSc.x,
        centerSc.y,
        avgRadPx,
        screenAngle - 0.54,
        screenAngle + 0.54
      );
      ctx.lineWidth = 4.5;
      ctx.lineCap = "round";
      ctx.strokeStyle = glowStroke;
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(
        centerSc.x,
        centerSc.y,
        avgRadPx,
        screenAngle - 0.5,
        screenAngle + 0.5
      );
      ctx.lineWidth = 2.2;
      ctx.lineCap = "round";
      ctx.strokeStyle = primaryStroke;
      ctx.stroke();

      // 2. Short tether + highlighted 0.8" edge bar along the terrain boundary
      if (c.gap2D > 0.03) {
        ctx.beginPath();
        ctx.moveTo(baseSc.x, baseSc.y);
        ctx.lineTo(terrSc.x, terrSc.y);
        ctx.setLineDash([3, 3]);
        ctx.lineWidth = 1.4;
        ctx.strokeStyle = primaryStroke;
        ctx.stroke();
        ctx.setLineDash([]);
      }

      const halfTickPx = Math.min(18, Math.max(8, 0.45 * rc.pxPerInch));
      // Note: world +y flips to screen -y
      const tx = c.edgeTangent.x;
      const ty = -c.edgeTangent.y;
      ctx.beginPath();
      ctx.moveTo(terrSc.x - tx * halfTickPx, terrSc.y - ty * halfTickPx);
      ctx.lineTo(terrSc.x + tx * halfTickPx, terrSc.y + ty * halfTickPx);
      ctx.lineWidth = 3;
      ctx.lineCap = "round";
      ctx.strokeStyle = primaryStroke;
      ctx.stroke();

      // 3. Tiny Vector Shield Crest Pip centered on `terrSc`
      drawMiniShieldPip(
        ctx,
        terrSc.x,
        terrSc.y,
        isGrantingAgainstRay ? primaryStroke : "#94a3b8",
        !hasObserver
          ? "rgba(6, 36, 28, 0.95)"
          : isGrantingAgainstRay
          ? "rgba(42, 28, 6, 0.95)"
          : "rgba(15, 23, 34, 0.88)"
      );
      ctx.restore();
    }
  }
}

export function drawMiniShieldPip(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  stroke: string,
  fill: string
): void {
  const w = 6.2;
  const h = 7.4;
  ctx.save();
  ctx.translate(cx, cy);
  ctx.beginPath();
  ctx.moveTo(0, -h);
  ctx.lineTo(w, -h * 0.62);
  ctx.lineTo(w * 0.88, h * 0.12);
  ctx.quadraticCurveTo(w * 0.45, h * 0.72, 0, h);
  ctx.quadraticCurveTo(-w * 0.45, h * 0.72, -w * 0.88, h * 0.12);
  ctx.lineTo(-w, -h * 0.62);
  ctx.closePath();
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = stroke;
  ctx.stroke();

  // Inner vertical shield spine accent
  ctx.beginPath();
  ctx.moveTo(0, -h * 0.55);
  ctx.lineTo(0, h * 0.58);
  ctx.lineWidth = 1;
  ctx.strokeStyle = stroke;
  ctx.stroke();
  ctx.restore();
}
