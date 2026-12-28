import type { LoSRaySample25D, LoSResult25D, UnitProfile } from "./types";
import {
  BOARD_MAT_THEME,
  LOS_AND_RING_THEME,
  SIDE_TOKEN_THEME,
  TERRAIN_MATERIAL_THEME,
} from "./canvas/canvasTheme";

const SLICE_HEIGHT_CSS_PX = 164;

export interface LoSSliceRendererOptions {
  idleLines?: readonly string[];
  idleGrid?: boolean;
}

export class LoSSliceRenderer {
  private container: HTMLElement;
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private resizeObserver: ResizeObserver | null = null;

  private cssWidth = 280;
  private cssHeight = SLICE_HEIGHT_CSS_PX;
  private targetHeightPx: number;
  private dpr = 1;
  private idleLines: readonly string[];
  private idleGrid: boolean;

  private lastResult: LoSResult25D | null = null;
  private lastObserver?: UnitProfile;
  private lastTarget?: UnitProfile;

  constructor(
    container: HTMLElement,
    heightPx = SLICE_HEIGHT_CSS_PX,
    options?: LoSSliceRendererOptions
  ) {
    this.container = container;
    this.targetHeightPx = heightPx;
    this.cssHeight = heightPx;
    this.idleLines = options?.idleLines ?? [
      "Select an Observer token, then",
      "Alt + Click a Target (or pick above)",
    ];
    this.idleGrid = Boolean(options?.idleGrid);
    this.canvas = document.createElement("canvas");
    this.canvas.className = "los-slice-canvas";
    this.container.appendChild(this.canvas);

    const ctx = this.canvas.getContext("2d");
    if (!ctx) {
      throw new Error("2D context unavailable for LoS slice canvas");
    }
    this.ctx = ctx;

    if (typeof ResizeObserver !== "undefined") {
      this.resizeObserver = new ResizeObserver(() => {
        this.syncSize();
        this.redraw();
      });
      this.resizeObserver.observe(this.container);
    }

    this.syncSize();
    this.redraw();
  }

  private syncSize(): void {
    const rect = this.container.getBoundingClientRect();
    this.cssWidth = Math.max(200, Math.floor(rect.width || 280));
    this.cssHeight = this.targetHeightPx;
    this.dpr = window.devicePixelRatio || 1;

    this.canvas.width = Math.floor(this.cssWidth * this.dpr);
    this.canvas.height = Math.floor(this.cssHeight * this.dpr);
    this.canvas.style.width = `${this.cssWidth}px`;
    this.canvas.style.height = `${this.cssHeight}px`;
  }

  render(
    result: LoSResult25D | null,
    observerProfile?: UnitProfile,
    targetProfile?: UnitProfile
  ): void {
    this.lastResult = result;
    this.lastObserver = observerProfile;
    this.lastTarget = targetProfile;
    const rect = this.container.getBoundingClientRect();
    if (
      rect.width > 0 &&
      Math.abs(Math.floor(rect.width) - this.cssWidth) >= 1
    ) {
      this.syncSize();
    }
    this.redraw();
  }

  private redraw(): void {
    const ctx = this.ctx;
    const w = this.cssWidth;
    const h = this.cssHeight;

    ctx.save();
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);

    // Background frame
    ctx.fillStyle = BOARD_MAT_THEME.sliceBg;
    ctx.fillRect(0, 0, w, h);

    if (!this.lastResult || !this.lastObserver || !this.lastTarget) {
      this.drawEmptyState(ctx, w, h);
      ctx.restore();
      return;
    }

    const res = this.lastResult;
    const obs = this.lastObserver;
    const tgt = this.lastTarget;

    // Layout margins: Observer silhouette column sits [x0 - colW .. x0], Target sits [x1 .. x1 + colW]
    const colW = 12;
    const padLeft = 30 + colW;
    const padRight = 14 + colW;
    const padTop = 20;
    const padBottom = 22;

    const plotW = Math.max(40, w - padLeft - padRight);
    const plotH = Math.max(40, h - padTop - padBottom);
    const x0 = padLeft;
    const x1 = padLeft + plotW;
    const yTop = padTop;
    const yBottom = padTop + plotH;

    const domainDist = Math.max(0.01, res.horizGap);
    const dToX = (d: number): number => {
      if (res.horizGap <= 1e-5) {
        return x0 + plotW * 0.5;
      }
      return x0 + (Math.max(0, Math.min(domainDist, d)) / domainDist) * plotW;
    };

    let minZ = Math.min(0, res.z1, res.z2);
    let maxZ = Math.max(2.0, res.eyeZ, res.z2 + res.h2);
    for (const iv of res.intervals) {
      const finiteTop =
        Number.isFinite(iv.obstacleTop) && iv.obstacleTop < 50
          ? iv.obstacleTop
          : iv.floorZ;
      minZ = Math.min(minZ, iv.floorZ, finiteTop);
      maxZ = Math.max(maxZ, iv.floorZ, finiteTop);
      if (iv.slabs) {
        for (const slab of iv.slabs) {
          minZ = Math.min(minZ, slab.bottomZ);
          maxZ = Math.max(maxZ, slab.topZ);
        }
      }
      if (iv.unitBodies) {
        for (const ub of iv.unitBodies) {
          minZ = Math.min(minZ, ub.bottomZ);
          maxZ = Math.max(maxZ, ub.topZ);
        }
      }
    }
    minZ -= 0.6;
    maxZ += 0.85;
    const zSpan = Math.max(1, maxZ - minZ);

    const zToY = (z: number): number =>
      yBottom - ((z - minZ) / zSpan) * plotH;

    // 1. Subtle elevation grid & Y-axis labels
    const zStep = zSpan > 9 ? 2 : 1;
    const firstTickZ = Math.ceil(minZ / zStep) * zStep;
    ctx.font = "600 9.5px Consolas, monospace";
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";

    for (let zTick = firstTickZ; zTick <= maxZ; zTick += zStep) {
      const py = Math.round(zToY(zTick)) + 0.5;
      if (py < yTop - 2 || py > yBottom + 2) continue;

      ctx.beginPath();
      ctx.moveTo(x0 - colW, py);
      ctx.lineTo(x1 + colW, py);
      if (zTick === 0) {
        ctx.strokeStyle = "rgba(212, 168, 67, 0.42)";
        ctx.setLineDash([4, 3]);
      } else {
        ctx.strokeStyle = "rgba(255, 255, 255, 0.06)";
        ctx.setLineDash([]);
      }
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.setLineDash([]);

      const label = zTick > 0 ? `+${zTick}"` : `${zTick}"`;
      ctx.fillStyle =
        zTick === 0
          ? BOARD_MAT_THEME.axisZeroLabelFill
          : BOARD_MAT_THEME.axisMutedLabelFill;
      ctx.fillText(label, x0 - colW - 4, py);
    }

    // 2. Earth substrate, Intersected Terrain Blocks, & Suspended Hollow Decks across [0..horizGap]
    if (res.horizGap > 1e-5) {
      for (const iv of res.intervals) {
        const ix0 = dToX(iv.dStart);
        const ix1 = dToX(iv.dEnd);
        const iw = Math.max(1, ix1 - ix0);

        const isInfiniteBlocker =
          !Number.isFinite(iv.obstacleTop) || iv.obstacleTop >= 50;

        // Sub-surface earth fill up to min(0, obstacleTop) so trenches show a dipped cavity
        const earthSurfaceZ = iv.terrainId
          ? Math.min(0, isInfiniteBlocker ? iv.floorZ : iv.obstacleTop)
          : 0;
        const yEarth = zToY(earthSurfaceZ);
        if (yBottom > yEarth) {
          ctx.fillStyle = "rgba(58, 48, 36, 0.34)";
          ctx.fillRect(ix0, yEarth, iw, yBottom - yEarth);
        }

        if (!iv.terrainId) {
          // Natural 0" open ground surface line
          ctx.strokeStyle = BOARD_MAT_THEME.frameStroke;
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.moveTo(ix0, zToY(0));
          ctx.lineTo(ix1, zToY(0));
          ctx.stroke();
        } else if (isInfiniteBlocker) {
          // Rulebook v1.1 p. 31 Smoke: infinite-height vertical LoS column
          const baseZ = Math.max(0, iv.floorZ);
          const yBase = zToY(baseZ);
          const colH = Math.max(2, yBase - yTop);
          ctx.fillStyle = TERRAIN_MATERIAL_THEME.smoke.sliceFill;
          ctx.fillRect(ix0, yTop, iw, colH);

          ctx.save();
          ctx.setLineDash([4, 3]);
          ctx.strokeStyle = TERRAIN_MATERIAL_THEME.smoke.sliceStroke;
          ctx.lineWidth = 1.4;
          ctx.strokeRect(ix0, yTop, iw, colH);
          ctx.restore();
        } else if (iv.obstacleTop < 0) {
          // Recessed trench cavity floor & side walls up to 0"
          const yTrench = zToY(iv.obstacleTop);
          const yZero = zToY(0);
          ctx.fillStyle = TERRAIN_MATERIAL_THEME.sunkenTrench.sliceCavityFill;
          ctx.fillRect(ix0, yZero, iw, yTrench - yZero);

          ctx.strokeStyle = TERRAIN_MATERIAL_THEME.sunkenTrench.sliceWallStroke;
          ctx.lineWidth = 1.6;
          ctx.beginPath();
          ctx.moveTo(ix0, yZero);
          ctx.lineTo(ix0, yTrench);
          ctx.lineTo(ix1, yTrench);
          ctx.lineTo(ix1, yZero);
          ctx.stroke();
        } else {
          const baseZ = Math.min(0, iv.floorZ, iv.obstacleTop);
          const yBase = zToY(baseZ);
          const yBlockTop = zToY(iv.obstacleTop);
          const bh = Math.max(2, yBase - yBlockTop);

          ctx.fillStyle =
            iv.obstacleTop > 0
              ? TERRAIN_MATERIAL_THEME.sliceSolidBlock.elevatedFill
              : TERRAIN_MATERIAL_THEME.sliceSolidBlock.groundFill;
          ctx.fillRect(ix0, yBlockTop, iw, bh);

          ctx.strokeStyle =
            iv.obstacleTop > 0
              ? TERRAIN_MATERIAL_THEME.sliceSolidBlock.elevatedStroke
              : TERRAIN_MATERIAL_THEME.sliceSolidBlock.groundStroke;
          ctx.lineWidth = 1.5;
          ctx.strokeRect(ix0, yBlockTop, iw, bh);
        }

        // Suspended hollow bridge/overhang slabs `[bottomZ, topZ]`
        if (iv.slabs && iv.slabs.length > 0) {
          for (const slab of iv.slabs) {
            const yTopSlab = zToY(slab.topZ);
            const yBotSlab = zToY(slab.bottomZ);
            const sh = Math.max(3, yBotSlab - yTopSlab);
            ctx.fillStyle = TERRAIN_MATERIAL_THEME.bridge.sliceSlabFill;
            ctx.fillRect(ix0, yTopSlab, iw, sh);
            ctx.strokeStyle = TERRAIN_MATERIAL_THEME.bridge.sliceSlabStroke;
            ctx.lineWidth = 1.4;
            ctx.strokeRect(ix0, yTopSlab, iw, sh);
          }
        }

        // Compact terrain label if wide enough
        const topLabelPiece =
          iv.slabs && iv.slabs.length > 0
            ? iv.slabs[iv.slabs.length - 1]
            : null;
        if (iw >= 34 && (iv.terrainId || topLabelPiece)) {
          const labelTopZ = topLabelPiece ? topLabelPiece.topZ : iv.obstacleTop;
          const zTag =
            !Number.isFinite(labelTopZ) || labelTopZ >= 50
              ? "∞ LoS"
              : labelTopZ > 0
              ? `+${labelTopZ}"`
              : `${labelTopZ}"`;
          const rawLabel = `${topLabelPiece ? topLabelPiece.label : iv.label} (${zTag})`;
          ctx.save();
          ctx.font = "600 9px 'Segoe UI', system-ui, sans-serif";
          ctx.fillStyle = "#dfd9cc";
          ctx.textAlign = "center";
          ctx.textBaseline = "bottom";
          const midX = (ix0 + ix1) * 0.5;
          const labelY = Math.min(
            yBottom - 3,
            Math.max(yTop + 11, zToY(labelTopZ) - 3)
          );
          const clippedText = truncateToWidth(ctx, rawLabel, iw - 4);
          if (clippedText) {
            ctx.fillText(clippedText, midX, labelY);
          }
          ctx.restore();
        }
      }

      // 2b. Interposing 2.5D unit body-core cross-sections (merged per unitId, labeled `[CODE]`)
      const mergedUnitBodies = new Map<
        string,
        {
          unitId: string;
          code: string;
          side?: "south" | "north";
          dStart: number;
          dEnd: number;
          bottomZ: number;
          topZ: number;
        }
      >();
      for (const iv of res.intervals) {
        if (!iv.unitBodies || iv.unitBodies.length === 0) continue;
        for (const ub of iv.unitBodies) {
          const prev = mergedUnitBodies.get(ub.unitId);
          if (prev) {
            prev.dStart = Math.min(prev.dStart, iv.dStart);
            prev.dEnd = Math.max(prev.dEnd, iv.dEnd);
            prev.bottomZ = Math.min(prev.bottomZ, ub.bottomZ);
            prev.topZ = Math.max(prev.topZ, ub.topZ);
          } else {
            mergedUnitBodies.set(ub.unitId, {
              unitId: ub.unitId,
              code: ub.code,
              side: ub.side,
              dStart: iv.dStart,
              dEnd: iv.dEnd,
              bottomZ: ub.bottomZ,
              topZ: ub.topZ,
            });
          }
        }
      }

      for (const ub of mergedUnitBodies.values()) {
        const rawX0 = dToX(ub.dStart);
        const rawX1 = dToX(ub.dEnd);
        const midX = (rawX0 + rawX1) * 0.5;
        const drawW = Math.max(9, rawX1 - rawX0);
        const drawX = Math.max(x0 + 1, Math.min(x1 - drawW - 1, midX - drawW * 0.5));
        const yBodyTop = zToY(ub.topZ);
        const yBodyBot = zToY(ub.bottomZ);
        const bodyH = Math.max(4, yBodyBot - yBodyTop);

        const isSouth = ub.side === "south";
        const isNorth = ub.side === "north";
        const fillStyle = isSouth
          ? SIDE_TOKEN_THEME.south.bodyCoreFill
          : isNorth
          ? SIDE_TOKEN_THEME.north.bodyCoreFill
          : "rgba(203, 213, 225, 0.32)";
        const strokeStyle = isSouth
          ? SIDE_TOKEN_THEME.south.bodyCoreStroke
          : isNorth
          ? SIDE_TOKEN_THEME.north.bodyCoreStroke
          : "#e2e8f0";
        const labelStyle = isSouth
          ? SIDE_TOKEN_THEME.south.bodyCoreLabelFg
          : isNorth
          ? SIDE_TOKEN_THEME.north.bodyCoreLabelFg
          : "#f1f5f9";

        ctx.save();
        ctx.fillStyle = fillStyle;
        ctx.fillRect(drawX, yBodyTop, drawW, bodyH);

        // Subtle diagonal hatch inside body-core to distinguish physical models from stone walls
        ctx.beginPath();
        ctx.rect(drawX, yBodyTop, drawW, bodyH);
        ctx.clip();
        ctx.strokeStyle = isSouth
          ? SIDE_TOKEN_THEME.south.bodyCoreHatch
          : isNorth
          ? SIDE_TOKEN_THEME.north.bodyCoreHatch
          : "rgba(226, 232, 240, 0.30)";
        ctx.lineWidth = 1;
        for (let hy = yBodyTop - drawW; hy < yBodyBot + drawW; hy += 5) {
          ctx.beginPath();
          ctx.moveTo(drawX, hy);
          ctx.lineTo(drawX + drawW, hy + drawW);
          ctx.stroke();
        }
        ctx.restore();

        ctx.save();
        ctx.strokeStyle = strokeStyle;
        ctx.lineWidth = 1.4;
        ctx.strokeRect(drawX, yBodyTop, drawW, bodyH);

        // Crisp `[CODE]` label above interposing body-core
        ctx.font = "700 9px 'Segoe UI', system-ui, sans-serif";
        ctx.fillStyle = labelStyle;
        ctx.textAlign = "center";
        ctx.textBaseline = "bottom";
        ctx.fillText(
          `[${ub.code}]`,
          drawX + drawW * 0.5,
          Math.max(yTop + 10, yBodyTop - 3)
        );
        ctx.restore();
      }
    }

    const obsStartX = res.horizGap <= 1e-5 ? x0 + plotW * 0.5 - colW : x0 - colW;
    const obsEdgeX = obsStartX + colW;
    const tgtEdgeX = res.horizGap <= 1e-5 ? x0 + plotW * 0.5 : x1;

    // 3. Sight Cone Shading (for CLEAR or PARTIAL)
    const eyeScreenX = obsEdgeX;
    const eyeScreenY = zToY(res.eyeZ);
    const tgtTopY = zToY(res.z2 + res.h2);
    const tgtBaseY = zToY(res.z2);

    if (res.status === "CLEAR") {
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(eyeScreenX, eyeScreenY);
      ctx.lineTo(tgtEdgeX, tgtTopY);
      ctx.lineTo(tgtEdgeX, tgtBaseY);
      ctx.closePath();
      ctx.fillStyle = LOS_AND_RING_THEME.los.clear.coneFill;
      ctx.fill();
      ctx.restore();
    } else if (res.status === "PARTIAL") {
      const visBottomZ = Math.max(
        res.z2,
        Math.min(res.z2 + res.h2, res.minVisibleTargetZ)
      );
      const visBottomY = zToY(visBottomZ);
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(eyeScreenX, eyeScreenY);
      ctx.lineTo(tgtEdgeX, tgtTopY);
      ctx.lineTo(tgtEdgeX, visBottomY);
      ctx.closePath();
      ctx.fillStyle = LOS_AND_RING_THEME.los.partial.coneFill;
      ctx.fill();

      // Shadow-horizon ray in amber
      ctx.beginPath();
      ctx.moveTo(eyeScreenX, eyeScreenY);
      ctx.lineTo(tgtEdgeX, visBottomY);
      ctx.setLineDash([3, 3]);
      ctx.strokeStyle = LOS_AND_RING_THEME.los.partial.horizonRay;
      ctx.lineWidth = 1.2;
      ctx.stroke();
      ctx.restore();
    }

    // 4. Observer & Target Silhouette Blocks
    this.drawSilhouetteColumn(
      ctx,
      obsStartX,
      colW,
      zToY(res.z1 + res.h1),
      zToY(res.z1),
      obs.side === "south",
      obs.code,
      null
    );

    const partialShadowY =
      res.status === "PARTIAL" &&
      Number.isFinite(res.minVisibleTargetZ) &&
      res.minVisibleTargetZ > res.z2 &&
      res.minVisibleTargetZ < res.z2 + res.h2
        ? zToY(res.minVisibleTargetZ)
        : null;

    this.drawSilhouetteColumn(
      ctx,
      tgtEdgeX,
      colW,
      tgtTopY,
      tgtBaseY,
      tgt.side === "south",
      tgt.code,
      partialShadowY
    );

    // 5. Sight Rays (Base ray & Top ray)
    this.drawSightRay(
      ctx,
      eyeScreenX,
      eyeScreenY,
      tgtEdgeX,
      tgtBaseY,
      res.baseRay,
      dToX,
      zToY,
      false
    );
    this.drawSightRay(
      ctx,
      eyeScreenX,
      eyeScreenY,
      tgtEdgeX,
      tgtTopY,
      res.topRay,
      dToX,
      zToY,
      true
    );

    // 6. Observer Eye Marker
    ctx.save();
    ctx.beginPath();
    ctx.arc(eyeScreenX, eyeScreenY, 3.6, 0, Math.PI * 2);
    ctx.fillStyle = LOS_AND_RING_THEME.los.eyeMarkerFill;
    ctx.fill();
    ctx.lineWidth = 1.4;
    ctx.strokeStyle = BOARD_MAT_THEME.voidInk;
    ctx.stroke();
    ctx.restore();

    // 7. Bottom Horizontal Distance Axis
    ctx.strokeStyle = "#2d3542";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x0, yBottom + 4);
    ctx.lineTo(x1, yBottom + 4);
    ctx.stroke();

    ctx.font = "600 9.5px Consolas, monospace";
    ctx.fillStyle = "#98948a";
    ctx.textBaseline = "top";

    if (res.horizGap <= 1e-5) {
      ctx.textAlign = "center";
      ctx.fillText(`0.00" (Base Contact)`, x0 + plotW * 0.5, yBottom + 7);
    } else {
      ctx.textAlign = "left";
      ctx.fillText(`0"`, x0, yBottom + 7);
      if (plotW >= 130) {
        ctx.textAlign = "center";
        ctx.fillText(`${(res.horizGap * 0.5).toFixed(1)}"`, x0 + plotW * 0.5, yBottom + 7);
      }
      ctx.textAlign = "right";
      ctx.fillStyle = "#e6e2d8";
      ctx.fillText(`${res.horizGap.toFixed(2)}"`, x1, yBottom + 7);
    }

    ctx.restore();
  }

  private drawSilhouetteColumn(
    ctx: CanvasRenderingContext2D,
    x: number,
    width: number,
    yTop: number,
    yBottom: number,
    isSouth: boolean,
    code: string,
    partialSplitY: number | null
  ): void {
    const height = Math.max(3, yBottom - yTop);
    ctx.save();

    const sideTheme = isSouth ? SIDE_TOKEN_THEME.south : SIDE_TOKEN_THEME.north;
    if (partialSplitY !== null && partialSplitY > yTop && partialSplitY < yBottom) {
      // Visible upper segment
      ctx.fillStyle = sideTheme.silhouetteVisibleFill;
      ctx.fillRect(x, yTop, width, partialSplitY - yTop);

      // Shadowed lower segment
      ctx.fillStyle = sideTheme.silhouetteShadowFill;
      ctx.fillRect(x, partialSplitY, width, yBottom - partialSplitY);

      ctx.strokeStyle = LOS_AND_RING_THEME.los.partial.stroke;
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(x - 1, partialSplitY);
      ctx.lineTo(x + width + 1, partialSplitY);
      ctx.stroke();
    } else {
      ctx.fillStyle = sideTheme.silhouetteFill;
      ctx.fillRect(x, yTop, width, height);
    }

    ctx.strokeStyle = sideTheme.silhouetteStroke;
    ctx.lineWidth = 1.4;
    ctx.strokeRect(x, yTop, width, height);

    // Code badge above column
    ctx.font = "700 9.5px 'Segoe UI', system-ui, sans-serif";
    ctx.fillStyle = sideTheme.silhouetteLabelFg;
    ctx.textAlign = "center";
    ctx.textBaseline = "bottom";
    ctx.fillText(code, x + width * 0.5, Math.max(11, yTop - 3));

    ctx.restore();
  }

  private drawSightRay(
    ctx: CanvasRenderingContext2D,
    xStart: number,
    yStart: number,
    xEnd: number,
    yEnd: number,
    ray: LoSRaySample25D,
    dToX: (d: number) => number,
    zToY: (z: number) => number,
    isPrimaryTopRay: boolean
  ): void {
    ctx.save();
    if (ray.clear) {
      ctx.beginPath();
      ctx.moveTo(xStart, yStart);
      ctx.lineTo(xEnd, yEnd);
      ctx.strokeStyle = isPrimaryTopRay
        ? LOS_AND_RING_THEME.los.clear.stroke
        : LOS_AND_RING_THEME.los.clear.secondaryRay;
      ctx.lineWidth = isPrimaryTopRay ? 2 : 1.4;
      ctx.stroke();
      ctx.restore();
      return;
    }

    const clipX =
      ray.clipDist !== null ? dToX(ray.clipDist) : (xStart + xEnd) * 0.5;
    const clipY =
      ray.clipZ !== null ? zToY(ray.clipZ) : (yStart + yEnd) * 0.5;

    // Solid ray up to obstacle hit point
    ctx.beginPath();
    ctx.moveTo(xStart, yStart);
    ctx.lineTo(clipX, clipY);
    ctx.strokeStyle = isPrimaryTopRay
      ? LOS_AND_RING_THEME.los.blocked.stroke
      : LOS_AND_RING_THEME.los.blocked.secondaryRay;
    ctx.lineWidth = isPrimaryTopRay ? 1.9 : 1.3;
    ctx.stroke();

    // Dashed occluded continuation beyond obstacle
    ctx.beginPath();
    ctx.moveTo(clipX, clipY);
    ctx.lineTo(xEnd, yEnd);
    ctx.setLineDash([3, 3]);
    ctx.strokeStyle = LOS_AND_RING_THEME.los.blocked.sliceOccludedRay;
    ctx.lineWidth = 1.1;
    ctx.stroke();
    ctx.setLineDash([]);

    // Crisp 'X' clip marker
    const r = isPrimaryTopRay ? 3.4 : 2.6;
    ctx.beginPath();
    ctx.moveTo(clipX - r, clipY - r);
    ctx.lineTo(clipX + r, clipY + r);
    ctx.moveTo(clipX + r, clipY - r);
    ctx.lineTo(clipX - r, clipY + r);
    ctx.strokeStyle = LOS_AND_RING_THEME.los.blocked.clipMark;
    ctx.lineWidth = 1.6;
    ctx.stroke();

    ctx.restore();
  }

  private drawEmptyState(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number
  ): void {
    const midY = Math.round(h * 0.72) + 0.5;

    if (this.idleGrid) {
      const padL = 30;
      const padR = 12;
      const padT = 14;
      const padB = 16;
      const plotW = Math.max(40, w - padL - padR);
      const plotH = Math.max(40, h - padT - padB);
      const zLevels: Array<{ z: number; frac: number }> = [
        { z: 4, frac: 0.1 },
        { z: 2, frac: 0.42 },
        { z: 0, frac: 0.74 },
      ];

      ctx.font = "600 9px Consolas, monospace";
      ctx.textAlign = "right";
      ctx.textBaseline = "middle";
      for (const lvl of zLevels) {
        const py = Math.round(padT + plotH * lvl.frac) + 0.5;
        ctx.beginPath();
        ctx.moveTo(padL, py);
        ctx.lineTo(padL + plotW, py);
        if (lvl.z === 0) {
          ctx.strokeStyle = "rgba(212, 168, 67, 0.28)";
          ctx.setLineDash([4, 3]);
        } else {
          ctx.strokeStyle = "rgba(255, 255, 255, 0.055)";
          ctx.setLineDash([]);
        }
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.setLineDash([]);

        ctx.fillStyle = lvl.z === 0 ? "rgba(212, 168, 67, 0.65)" : "rgba(127, 134, 145, 0.6)";
        ctx.fillText(lvl.z > 0 ? `+${lvl.z}"` : `0"`, padL - 5, py);
      }

      // Subtle vertical elevation grid columns
      ctx.strokeStyle = "rgba(255, 255, 255, 0.035)";
      ctx.lineWidth = 1;
      for (let i = 1; i <= 4; i++) {
        const px = Math.round(padL + (plotW * i) / 5) + 0.5;
        ctx.beginPath();
        ctx.moveTo(px, padT);
        ctx.lineTo(px, padT + plotH);
        ctx.stroke();
      }
    } else {
      ctx.strokeStyle = "rgba(212, 168, 67, 0.25)";
      ctx.setLineDash([4, 4]);
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(16, midY);
      ctx.lineTo(w - 16, midY);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    ctx.font = "600 10.5px 'Segoe UI', system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    if (this.idleLines.length <= 1) {
      ctx.fillStyle = "#98948a";
      ctx.fillText(this.idleLines[0] ?? "", w * 0.5, h * 0.48);
    } else {
      ctx.fillStyle = "#98948a";
      ctx.fillText(this.idleLines[0] ?? "", w * 0.5, h * 0.38);
      ctx.fillStyle = BOARD_MAT_THEME.axisZeroLabelFill;
      ctx.fillText(this.idleLines[1] ?? "", w * 0.5, h * 0.54);
    }
  }
}

function truncateToWidth(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number
): string {
  if (maxWidth <= 12) return "";
  if (ctx.measureText(text).width <= maxWidth) return text;
  let trimmed = text;
  while (trimmed.length > 3 && ctx.measureText(`${trimmed}…`).width > maxWidth) {
    trimmed = trimmed.slice(0, -1);
  }
  return trimmed.length > 2 ? `${trimmed}…` : "";
}
