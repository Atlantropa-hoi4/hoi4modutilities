import { Country, Province, Point, State, Zone, Terrain, StrategicRegion, WithCondition } from "../../src/previewdef/worldmap/definitions";
import { FEWorldMap, Loader } from "./loader";
import { ViewPoint } from "./viewpoint";
import { bboxCenter, distanceSqr, distanceHamming } from "./graphutils";
import { TopBar, topBarHeight, ColorSet, ViewMode } from "./topbar";
import { Subscriber } from "../util/event";
import { arrayToMap } from "../util/common";
import { feLocalize } from "../util/i18n";
import { max, padStart } from "lodash";
import { combineLatest, fromEvent } from 'rxjs';
import { distinctUntilChanged } from 'rxjs/operators';
import { applyCondition, ConditionItem } from "../../src/hoiformat/condition";
import { AnimationFrameScheduler } from './framescheduler';
import { ResourceImageCache } from './resourceimagecache';
import type { MapFont } from '../../src/previewdef/worldmap/definitions';
import type { CountryLabel, CountryLabelRegion } from './countrylabels';
import { createCountryNameResolver } from '../../src/previewdef/worldmap/loader/countrylocalisation';

const landWarning = 0xE02020;
const landNoWarning = 0x7FFF7F;
const waterWarning = 0xC00000;
const waterNoWarning = 0x20E020;

const renderScaleByViewMode: Record<ViewMode, { edge: number, labels: number }> = {
    province: { edge: 2, labels: 3 },
    state: { edge: 1, labels: 1 },
    country: { edge: 0.25, labels: 0.25 },
    strategicregion: { edge: 0.25, labels: 0.25 },
    warnings: { edge: 2, labels: 3 },
};

interface RenderContext {
    topBar: TopBar;
    viewPoint: ViewPoint;
    mapCanvasContext: CanvasRenderingContext2D;
    provinceToState: Record<number, number | undefined>;
    provinceToStrategicRegion: Record<number, number | undefined>;
    renderedProvincesByOffset: Record<number, Province[]>;
    renderedProvincesById: Record<number, Province>;
    overwriteRenderPrecision?: number;
    preciseEdge?: boolean;
    demilitarizedZonePattern?: CanvasPattern;
    extraState: any;
    countryLabels: CountryLabel[];
}

export class Renderer extends Subscriber {
    private canvasWidth: number = 0;
    private canvasHeight: number = 0;
    
    private backCanvas: HTMLCanvasElement;
    private mapCanvas: HTMLCanvasElement;
    private mainCanvasContext: CanvasRenderingContext2D;
    private backCanvasContext: CanvasRenderingContext2D;
    
    private cursorX = 0;
    private cursorY = 0;
    private renderScheduler: AnimationFrameScheduler;
    private disposed = false;
    private countryLabelsMap: FEWorldMap | undefined;
    private countryLabelsPreparation: Promise<void> | undefined;
    private static mapFontImages = new Map<string, HTMLImageElement>();
    private static mapFontImagePromises = new Map<string, Promise<HTMLImageElement | undefined>>();
    private static fontCacheEpoch = 0;
    private static countryLabelsCache = new WeakMap<FEWorldMap, { conditions: string; labels: CountryLabel[] }>();
    private static countryLabelCalculator: typeof import('./countrylabels')['calculateCountryLabels'] | undefined;
    private static countryLabelModulePromise: Promise<void> | undefined;

    private static resourceImages = new ResourceImageCache();

    constructor(private mainCanvas: HTMLCanvasElement, private viewPoint: ViewPoint, private loader: Loader, private topBar: TopBar) {
        super();

        this.mainCanvasContext = this.mainCanvas.getContext('2d')!;
        this.backCanvas = document.createElement('canvas');
        this.backCanvasContext = this.backCanvas.getContext('2d')!;
        this.mapCanvas = document.createElement('canvas');
        this.renderScheduler = new AnimationFrameScheduler(this.renderCanvasNow);

        this.addSubscription(fromEvent(window, 'resize').subscribe(this.resizeCanvas));
        this.registerCanvasEventHandlers();
        this.resizeCanvas();

        this.addSubscription(loader.worldMap$.subscribe(this.reloadImages));
        this.addSubscription(loader.worldMap$.subscribe(this.invalidateMap));
        this.addSubscription(loader.worldMap$.subscribe(worldMap => { Renderer.countryLabelsCache.delete(worldMap); }));
        this.addSubscription(loader.loading$.pipe(distinctUntilChanged()).subscribe(this.invalidateMap));
        this.addSubscription(viewPoint.changed$.subscribe(this.renderCanvas));
        this.addSubscription(
            combineLatest([
                loader.progress$,
                topBar.viewMode$,
                topBar.colorSet$,
                topBar.hoverProvinceId$,
                topBar.selectedProvinceId$,
                topBar.hoverStateId$,
                topBar.selectedStateId$,
                topBar.hoverCountryTag$,
                topBar.selectedCountryTag$,
                topBar.hoverStrategicRegionId$,
                topBar.selectedStrategicRegionId$,
                topBar.warningFilter.selectedValues$,
                topBar.display.selectedValues$,
                topBar.selectedConditions$,
            ]).pipe(
                distinctUntilChanged((x, y) => x.every((v, i) => v === y[i]))
            ).subscribe(this.renderCanvas)
        );
    }

    public dispose(): void {
        this.disposed = true;
        Renderer.fontCacheEpoch++;
        Renderer.mapFontImages.clear();
        Renderer.mapFontImagePromises.clear();
        this.renderScheduler.dispose();
        Renderer.resourceImages.clear();
        super.dispose();
    }

    private reloadImages = (worldMap: FEWorldMap) => {
        Renderer.resourceImages.sync(worldMap.resources, this.invalidateMap);
    };

    public static async prepareCountryLabels(mapFont?: MapFont, isCurrent: () => boolean = () => true): Promise<void> {
        if (!isCurrent()) { return; }
        Renderer.countryLabelModulePromise ??= import('./countrylabels.js').then(module => {
            Renderer.countryLabelCalculator = module.calculateCountryLabels;
        });
        await Renderer.countryLabelModulePromise;
        if (!isCurrent() || !mapFont || Renderer.mapFontImages.has(mapFont.imageUri)) { return; }
        const epoch = Renderer.fontCacheEpoch;
        let promise = Renderer.mapFontImagePromises.get(mapFont.imageUri);
        if (!promise) {
            promise = new Promise(resolve => {
                const image = new Image();
                image.onload = () => resolve(image);
                image.onerror = () => resolve(undefined);
                image.src = mapFont.imageUri;
            });
            Renderer.mapFontImagePromises.set(mapFont.imageUri, promise);
        }
        const image = await promise;
        if (image && isCurrent() && epoch === Renderer.fontCacheEpoch) {
            if (Renderer.mapFontImages.size >= 4) { Renderer.mapFontImages.clear(); Renderer.mapFontImagePromises.clear(); }
            Renderer.mapFontImages.set(mapFont.imageUri, image);
        }
    }

    private prepareCountryLabels(): void {
        const map = this.loader.worldMap;
        const generation = this.loader.mapGeneration;
        if (this.countryLabelsMap !== map) {
            this.countryLabelsMap = map;
            this.countryLabelsPreparation = undefined;
        }
        const isCurrent = () => !this.disposed && this.loader.isCurrentMap(map, generation);
        this.countryLabelsPreparation ??= this.loader.requestCountryLabels().then(async () => {
            if (!isCurrent()) { return; }
            await Renderer.prepareCountryLabels(map.countryLabels?.mapFont, isCurrent);
            if (isCurrent()) { Renderer.countryLabelsCache.delete(map); this.invalidateMap(); }
        }).catch(error => { if (isCurrent()) { console.error(error); } });
    }

    public renderCanvas = () => {
        this.renderScheduler.schedule();
    };

    private renderCanvasNow = () => {
        if (this.canvasWidth <= 0 && this.canvasHeight <= 0) {
            return;
        }

        const backCanvasContext = this.backCanvasContext;
    
        backCanvasContext.fillStyle = 'black';
        backCanvasContext.fillRect(0, 0, this.canvasWidth, this.canvasHeight);
        backCanvasContext.fillStyle = 'white';
        backCanvasContext.font = '12px sans-serif';

        this.renderMap();
        backCanvasContext.drawImage(this.mapCanvas, 0, 0);

        const viewMode = this.topBar.viewMode$.value;
        switch (viewMode) {
            case 'province':
            case 'warnings':
                this.renderProvinceHoverSelection(this.loader.worldMap);
                break;
            case 'state':
                this.renderStateHoverSelection(this.loader.worldMap);
                break;
            case 'country':
                this.renderCountryHoverSelection(this.loader.worldMap);
                break;
            case 'strategicregion':
                this.renderStrategicRegionHoverSelection(this.loader.worldMap);
                break;
        }

        if (this.loader.progressText !== '') {
            this.renderLoadingText(this.loader.progressText);
        } else if (this.loader.loading$.value) {
            this.renderLoadingText(feLocalize('worldmap.progress.visualizing', 'Visualizing map data: {0}', Math.round(this.loader.progress * 100) + '%'));
        }
    
        this.mainCanvasContext.drawImage(this.backCanvas, 0, 0);
    };
    
    private resizeCanvas = () => {
        this.canvasWidth = this.mainCanvas.width = this.mapCanvas.width = this.backCanvas.width = window.innerWidth;
        this.canvasHeight = this.mainCanvas.height = this.mapCanvas.height = this.backCanvas.height = window.innerHeight;
        this.renderCanvas();
    };

    private oldMapState: any = undefined;
    private invalidateMap = () => {
        this.oldMapState = undefined;
        this.renderCanvas();
    };

    private renderMap() {
        const worldMap = this.loader.worldMap;
        const displayOptions = this.topBar.display.selectedValues$.value;
        const newMapState = {
            worldMap,
            canvasWidth: this.canvasWidth,
            canvasHeight: this.canvasHeight,
            viewMode: this.topBar.viewMode$.value,
            colorSet: this.topBar.colorSet$.value,
            warningFilter: this.topBar.warningFilter.selectedValues$.value,
            selectedConditions: this.topBar.selectedConditions$.value,
            edgeVisible: displayOptions.includes('edge'),
            labelVisible: displayOptions.includes('label'),
            localisedLabelVisible: displayOptions.includes('localisedlabel'),
            countryNameVisible: displayOptions.includes('countryname'),
            adaptZooming: displayOptions.includes('adaptzooming'),
            fastRendering: displayOptions.includes('fastrending'),
            supplyVisible: displayOptions.includes('supply'),
            riverVisible: displayOptions.includes('river'),
            demilitarizedZoneVisible: displayOptions.includes('demilitarizedzone'),
            ...this.viewPoint.toJson(),
        };

        if (!this.loader.loading$.value && Renderer.isCountryNameVisible(this.topBar)) { this.prepareCountryLabels(); }

        // State not changed
        if (this.oldMapState !== undefined && Object.keys(newMapState).every(k => this.oldMapState[k] === (newMapState as any)[k])) {
            return;
        }
        this.oldMapState = newMapState;
        Renderer.renderMapImpl(this.mapCanvas, this.topBar, this.viewPoint, worldMap, {
            ...(newMapState.fastRendering ? {} : { preciseEdge: true, overwriteRenderPrecision: 1 }),
            countryLabels: this.loader.loading$.value ? [] : undefined,
        });
    }

    public static renderMapImpl(canvas: HTMLCanvasElement, topBar: TopBar, viewPoint: ViewPoint, worldMap: FEWorldMap, otherRenderContext?: Partial<RenderContext>) {
        const mapCanvasContext = canvas.getContext('2d')!;
        mapCanvasContext.fillStyle = 'black';
        mapCanvasContext.fillRect(0, 0, canvas.width, canvas.height);

        const renderContext: RenderContext = {
            topBar,
            viewPoint,
            mapCanvasContext,
            provinceToState: worldMap.getProvinceToStateMap(),
            provinceToStrategicRegion: worldMap.getProvinceToStrategicRegionMap(),
            renderedProvincesByOffset: {},
            renderedProvincesById: {},
            demilitarizedZonePattern: topBar.display.selectedValues$.value.includes('demilitarizedzone') ?
                mapCanvasContext.createPattern(createSlashPattern(), 'repeat') ?? undefined : undefined,
            extraState: undefined,
            countryLabels: [],
            ...otherRenderContext,
        };

        if (otherRenderContext?.countryLabels === undefined && Renderer.isCountryNameVisible(topBar)) {
            renderContext.countryLabels = Renderer.createCountryLabels(worldMap, renderContext);
        }

        const mapZone: Zone = { x: 0, y: 0, w: worldMap.width, h: worldMap.height };
        Renderer.renderAllOffsets(viewPoint, mapZone, worldMap.width, xOffset => Renderer.renderMapBackground(worldMap, xOffset, renderContext));

        Renderer.renderAllOffsets(viewPoint, mapZone, worldMap.width, xOffset => Renderer.renderMapForeground(worldMap, xOffset, renderContext));
    }

    private static renderMapBackground(worldMap: FEWorldMap, xOffset: number, renderContext: RenderContext) {
        const { mapCanvasContext: context, topBar, viewPoint, overwriteRenderPrecision } = renderContext;
        const scale = viewPoint.scale;
        const renderedProvinces = renderContext.renderedProvincesByOffset[xOffset] ?? [];
        const { renderedProvincesById } = renderContext;
        renderContext.renderedProvincesByOffset[xOffset] = renderedProvinces;
        const edgeVisible = Renderer.isEdgeVisible(topBar, viewPoint);

        worldMap.forEachProvince(province => {
            if (renderContext.viewPoint.bboxInView(province.boundingBox, xOffset)) {
                const color = getColorByColorSet(topBar.colorSet$.value, province, worldMap, renderContext);
                context.fillStyle = toColor(color);
                Renderer.renderProvince(viewPoint, context, province, scale, xOffset, overwriteRenderPrecision);
                renderedProvinces.push(province);
                renderedProvincesById[province.id] = province;
            }

            if (edgeVisible) {
                for (const edge of province.edges) {
                    if (edge.path.length > 0) {
                        continue;
                    }

                    const toProvince = worldMap.getProvinceById(edge.to);
                    if (!toProvince) {
                        continue;
                    }

                    const [startPoint, endPoint] = findNearestPoints(edge.start, edge.stop, province, toProvince);
                    if (renderContext.viewPoint.lineInView(startPoint, endPoint, xOffset)) {
                        if (!(province.id in renderedProvincesById)) {
                            renderedProvinces.push(province);
                            renderedProvincesById[province.id] = province;
                        }
                        if (!(edge.to in renderedProvincesById)) {
                            renderedProvinces.push(toProvince);
                            renderedProvincesById[edge.to] = toProvince;
                        }
                    }
                }
            }
        });
    }

    private static renderMapForeground(worldMap: FEWorldMap, xOffset: number, renderContext: RenderContext) {
        const { mapCanvasContext: context, topBar, viewPoint } = renderContext;

        if (renderContext.demilitarizedZonePattern) {
            Renderer.renderDemilitarizedZones(renderContext, worldMap, context, xOffset);
        }

        if (Renderer.isRiverVisible(topBar, viewPoint)) {
            Renderer.renderRivers(renderContext, worldMap, context, xOffset);
        }

        if (Renderer.isEdgeVisible(topBar, viewPoint)) {
            Renderer.renderAllEdges(renderContext, worldMap, context, xOffset);
        }

        if (Renderer.isSupplyVisible(topBar)) {
            Renderer.renderSupplyRelated(renderContext, worldMap, context, xOffset);
        }

        if (Renderer.isLabelVisible(topBar, viewPoint)) {
            Renderer.renderMapLabels(renderContext, worldMap, context, xOffset);
        }
        if (Renderer.isCountryNameVisible(topBar)) {
            Renderer.renderCountryLabels(renderContext, worldMap, context, xOffset);
        }
    }

    private static isEdgeVisible(topBar: TopBar, viewPoint: ViewPoint) {
        if (topBar.display.selectedValues$.value.includes('adaptzooming')) {
            const viewMode = topBar.viewMode$.value;
            const renderScale = renderScaleByViewMode[viewMode];
            const scale = viewPoint.scale;
            return renderScale.edge <= scale && topBar.display.selectedValues$.value.includes('edge');
        }

        return topBar.display.selectedValues$.value.includes('edge');
    }

    private static isLabelVisible(topBar: TopBar, viewPoint: ViewPoint) {
        if (topBar.display.selectedValues$.value.includes('adaptzooming')) {
            const viewMode = topBar.viewMode$.value;
            const renderScale = renderScaleByViewMode[viewMode];
            const scale = viewPoint.scale;
            return renderScale.labels <= scale && topBar.display.selectedValues$.value.includes('label');
        }

        return topBar.display.selectedValues$.value.includes('label');
    }

    private isMouseHighlightVisible() {
        return this.topBar.display.selectedValues$.value.includes('mousehighlight');
    }

    private isTooltipVisible() {
        return this.topBar.display.selectedValues$.value.includes('tooltip');
    }

    private static isSupplyVisible(topBar: TopBar) {
        return topBar.display.selectedValues$.value.includes('supply');
    }

    private static isRiverVisible(topBar: TopBar, viewPoint: ViewPoint) {
        if (topBar.display.selectedValues$.value.includes('adaptzooming')) {
            return 1 <= viewPoint.scale && topBar.display.selectedValues$.value.includes('river');
        }

        return topBar.display.selectedValues$.value.includes('river');
    }

    private static renderAllEdges(renderContext: RenderContext, worldMap: FEWorldMap, context: CanvasRenderingContext2D, xOffset: number) {
        const renderedProvinces = renderContext.renderedProvincesByOffset[xOffset] ?? [];
        const preciseEdge = renderContext.preciseEdge;

        context.strokeStyle = 'black';
        context.beginPath();
        for (const province of renderedProvinces) {
            Renderer.renderEdges(renderContext, province, worldMap, context, xOffset, false, preciseEdge);
        }
        context.stroke();

        context.strokeStyle = 'red';
        context.beginPath();
        for (const province of renderedProvinces) {
            Renderer.renderEdges(renderContext, province, worldMap, context, xOffset, true, preciseEdge);
        }
        context.stroke();
    }

    private static renderMapLabels(renderContext: RenderContext, worldMap: FEWorldMap, context: CanvasRenderingContext2D, xOffset: number) {
        const { provinceToState, provinceToStrategicRegion, topBar, viewPoint } = renderContext;
        const renderedProvinces = renderContext.renderedProvincesByOffset[xOffset] ?? [];
        const viewMode = topBar.viewMode$.value;
        const colorSet = topBar.colorSet$.value;
        const showSupply = Renderer.isSupplyVisible(topBar);

        context.font = '10px sans-serif';
        context.textAlign = 'center';
        context.textBaseline = 'middle';
        if (viewMode === 'province' || viewMode === 'warnings') {
            for (const province of renderedProvinces) {
                const provinceColor = showSupply && worldMap.getSupplyNodeByProvinceId(province.id) ? 0xFF0000 :
                    getColorByColorSet(colorSet, province, worldMap, renderContext);
                context.fillStyle = toColor(getHighConstrastColor(provinceColor));
                const labelPosition = province.centerOfMass;
                const state = worldMap.getStateById(provinceToState[province.id]);
                const victoryPoints = state?.victoryPoints[province.id];
                const localisedLabel = victoryPoints !== undefined && province.localisedName ? `${province.localisedName} (${victoryPoints})` : province.localisedName;
                renderLocalisedLabel(context, localisedLabel, province.id.toString(),
                    viewPoint.convertX(labelPosition.x + xOffset), viewPoint.convertY(labelPosition.y), topBar);
            }
        } else if (viewMode === 'country') {
            if (Renderer.isCountryNameVisible(topBar)) { return; }
            const renderedCountries = new Set<string>();
            for (const province of renderedProvinces) {
                const state = worldMap.getStateById(provinceToState[province.id]);
                const owner = solveWithCondition(state?.owner, topBar.selectedConditions$.value);
                if (!owner || renderedCountries.has(owner)) {
                    continue;
                }
                renderedCountries.add(owner);
                const country = worldMap.getCountryByTag(owner);
                const labelPosition = state?.centerOfMass ?? province.centerOfMass;
                const provinceColor = getColorByColorSet(colorSet, province, worldMap, renderContext);
                context.fillStyle = toColor(getHighConstrastColor(provinceColor));
                renderLocalisedLabel(context, country?.localisedName, owner, viewPoint.convertX(labelPosition.x + xOffset), viewPoint.convertY(labelPosition.y), topBar);
            }
        } else {
            const renderedRegions: Record<number, boolean> = {};
            const regionMap = viewMode === 'state' ? provinceToState : provinceToStrategicRegion;
            const getRegionById = viewMode === 'state' ? worldMap.getStateById : worldMap.getStrategicRegionById;

            for (const province of renderedProvinces) {
                const regionId = regionMap[province.id];
                if (regionId !== undefined && !renderedRegions[regionId]) {
                    renderedRegions[regionId] = true;
                    const region = getRegionById(regionId);
                    if (region) {
                        const labelPosition = region.centerOfMass;
                        const provinceAtLabel = worldMap.getProvinceByPosition(labelPosition.x, labelPosition.y);
                        const provinceColor = getColorByColorSet(colorSet, provinceAtLabel ?? province, worldMap, renderContext);
                        context.fillStyle = toColor(getHighConstrastColor(provinceColor));
                        renderLocalisedLabel(context, region.localisedName, region.id.toString(),
                            viewPoint.convertX(labelPosition.x + xOffset), viewPoint.convertY(labelPosition.y), topBar);
                        if (viewMode === 'state' && colorSet === 'resources') {
                            const { width } = Renderer.getResourcesSize(region as State, 0.7, 16);
                            Renderer.renderResources(context, region as State, viewPoint.convertX(labelPosition.x + xOffset) - width / 2, viewPoint.convertY(labelPosition.y) + 5, 0.7, 16);
                        }
                    }
                }
            }
        }
    }

    private static createCountryLabels(worldMap: FEWorldMap, renderContext: RenderContext): CountryLabel[] {
        const calculateCountryLabels = Renderer.countryLabelCalculator;
        if (!calculateCountryLabels) {
            return [];
        }

        const conditions = JSON.stringify(renderContext.topBar.selectedConditions$.value);
        const cached = Renderer.countryLabelsCache.get(worldMap);
        if (cached?.conditions === conditions) {
            return cached.labels;
        }

        const countries = new Map(worldMap.countries.filter((country): country is NonNullable<typeof country> => !!country)
            .map(country => [country.tag, country]));
        const provinces: Province[] = [];
        worldMap.forEachProvince(province => {
            provinces.push(province);
        });
        const ownerByProvince = new Map<number, string | undefined>();
        for (const province of provinces) {
            const stateId = renderContext.provinceToState[province.id];
            ownerByProvince.set(province.id,
                stateId === undefined ? undefined : solveWithCondition(worldMap.getStateById(stateId)?.owner, renderContext.topBar.selectedConditions$.value));
        }
        const regions: CountryLabelRegion[] = [];
        const namesByOwner = new Map<string, { text: string; textWidthRatio: number | undefined }>();
        const resolveName = createCountryNameResolver(worldMap.countryLabels, renderContext.topBar.selectedConditions$.value);

        for (const province of provinces) {
            const owner = ownerByProvince.get(province.id);
            const country = owner ? countries.get(owner) : undefined;
            if (province.type === 'land' && owner && country) {
                let name = namesByOwner.get(owner);
                if (!name) {
                    const text = resolveName(country);
                    const mapFont = worldMap.countryLabels?.mapFont;
                    const glyphs = mapFont ? Array.from(text.toLocaleUpperCase(), character => mapFont.glyphs[character.codePointAt(0)!]) : [];
                    name = { text, textWidthRatio: mapFont && glyphs.length > 0 && glyphs.every(glyph => !!glyph) ?
                        glyphs.reduce((sum, glyph) => sum + glyph!.xAdvance, 0) / mapFont.lineHeight : undefined };
                    namesByOwner.set(owner, name);
                }
                regions.push({
                    id: province.id,
                    owner,
                    ...name,
                    color: country.color,
                    boundingBox: province.boundingBox,
                    coverZones: province.coverZones,
                    boundaryPaths: province.edges
                        .filter(edge => edge.path.length > 0 && ownerByProvince.get(edge.to) !== owner)
                        .flatMap(edge => edge.path),
                    connections: province.edges
                        .filter(edge => edge.path.length === 0 && edge.type !== 'impassable' && edge.to > province.id &&
                            ownerByProvince.get(edge.to) === owner)
                        .flatMap(edge => {
                            const toProvince = worldMap.getProvinceById(edge.to);
                            return toProvince ? [{ from: edge.start ?? province.centerOfMass,
                                to: edge.stop ?? toProvince.centerOfMass }] : [];
                        }),
                    centerOfMass: province.centerOfMass,
                    mass: province.mass,
                    neighbours: province.edges
                        .filter(edge => (edge.path.length > 0 || edge.type !== 'impassable') &&
                            ownerByProvince.get(edge.to) === owner)
                        .map(edge => edge.to),
                });
            }
        }

        const labels = calculateCountryLabels(regions, worldMap.width);
        Renderer.countryLabelsCache.set(worldMap, { conditions, labels });
        return labels;
    }

    private static renderCountryLabels(renderContext: RenderContext, worldMap: FEWorldMap, context: CanvasRenderingContext2D, xOffset: number) {
        const { viewPoint } = renderContext;
        for (const label of renderContext.countryLabels) {
            if (label.text === label.owner || !viewPoint.bboxInView(label.boundingBox, xOffset)) {
                continue;
            }
            const center = label.center;
            const maxWidth = label.maxWidth * viewPoint.scale;
            let fontSize = label.fontSize * viewPoint.scale;
            if (fontSize < 5 || maxWidth < 8) {
                continue;
            }

            const text = label.text.toLocaleUpperCase();
            context.save();
            context.textAlign = 'center';
            context.textBaseline = 'middle';
            const fillColor = getHighConstrastColor(label.color);
            context.fillStyle = toColor(fillColor);
            context.strokeStyle = toColor(fillColor === 0 ? 0xFFFFFF : 0);
            context.lineWidth = Math.max(1.5, fontSize * 0.1);
            context.lineJoin = 'round';

            const mapFont = worldMap.countryLabels?.mapFont;
            const mapFontImage = mapFont ? Renderer.mapFontImages.get(mapFont.imageUri) : undefined;
            if (mapFont && mapFontImage && Renderer.renderBitmapCountryLabel(
                context, text, mapFont, mapFontImage, label, viewPoint, xOffset, fontSize, maxWidth)) {
                context.restore();
                continue;
            }

            context.font = `600 ${fontSize}px "Arial Narrow", sans-serif`;
            let widths = Array.from(text, character => context.measureText(character).width);
            let textWidth = widths.reduce((sum, width) => sum + width, 0);
            if (textWidth > maxWidth) {
                fontSize *= maxWidth / textWidth;
                if (fontSize < 5) {
                    context.restore();
                    continue;
                }
                context.font = `600 ${fontSize}px "Arial Narrow", sans-serif`;
                widths = Array.from(text, character => context.measureText(character).width);
                textWidth = widths.reduce((sum, width) => sum + width, 0);
            }

            Renderer.renderCountryGlyphs(context, label, viewPoint, xOffset, widths, maxWidth, (index) => {
                const character = Array.from(text)[index];
                context.strokeText(character, 0, 0);
                context.fillText(character, 0, 0);
            });
            context.restore();
        }
    }

    private static renderBitmapCountryLabel(context: CanvasRenderingContext2D, text: string, font: MapFont,
        image: HTMLImageElement, label: CountryLabel, viewPoint: ViewPoint, xOffset: number,
        fontSize: number, maxWidth: number): boolean {
        const glyphs = Array.from(text, character => font.glyphs[character.codePointAt(0)!]);
        if (glyphs.some(glyph => !glyph)) {
            return false;
        }

        let scale = fontSize / font.lineHeight;
        const advance = glyphs.reduce((sum, glyph) => sum + glyph!.xAdvance, 0);
        scale = Math.min(scale, maxWidth / Math.max(1, advance));
        if (font.lineHeight * scale < 5) {
            return true;
        }

        const advances = glyphs.map(glyph => glyph!.xAdvance * scale);
        Renderer.renderCountryGlyphs(context, label, viewPoint, xOffset, advances, maxWidth, index => {
            const glyph = glyphs[index]!;
            if (glyph.w > 0 && glyph.h > 0) {
                context.drawImage(image, glyph.x, glyph.y, glyph.w, glyph.h,
                    -glyph.xAdvance * scale / 2 + glyph.xOffset * scale,
                    (glyph.yOffset - font.lineHeight / 2) * scale,
                    glyph.w * scale, glyph.h * scale);
            }
        });
        return true;
    }

    private static renderCountryGlyphs(context: CanvasRenderingContext2D, label: CountryLabel, viewPoint: ViewPoint,
        xOffset: number, advances: number[], maxWidth: number, renderGlyph: (index: number) => void) {
        const naturalAdvance = advances.reduce((sum, advance) => sum + advance, 0);
        const spacing = advances.length > 1 ? Math.max(0, maxWidth - naturalAdvance) / (advances.length - 1) : 0;
        const totalAdvance = naturalAdvance + spacing * Math.max(0, advances.length - 1);
        let cursor = -totalAdvance / 2;
        if (!label.arc) {
            context.translate(viewPoint.convertX(label.center.x + xOffset), viewPoint.convertY(label.center.y));
            context.rotate(label.angle);
            advances.forEach((advance, index) => {
                context.save();
                context.translate(cursor + advance / 2, 0);
                renderGlyph(index);
                context.restore();
                cursor += advance + spacing;
            });
            return;
        }

        const arc = label.arc;
        const radius = arc.radius * viewPoint.scale;
        const arcCenterX = viewPoint.convertX(label.center.x + arc.centerOffset.x + xOffset);
        const arcCenterY = viewPoint.convertY(label.center.y + arc.centerOffset.y);
        advances.forEach((advance, index) => {
            const offset = cursor + advance / 2;
            const angle = arc.centerAngle + arc.direction * offset / radius;
            context.save();
            context.translate(arcCenterX + Math.cos(angle) * radius, arcCenterY + Math.sin(angle) * radius);
            context.rotate(angle + arc.direction * Math.PI / 2);
            renderGlyph(index);
            context.restore();
            cursor += advance + spacing;
        });
    }

    private static isCountryNameVisible(topBar: TopBar) {
        return topBar.colorSet$.value === 'owner' && topBar.display.selectedValues$.value.includes('countryname');
    }

    private static renderEdges(
        renderContext: RenderContext,
        province: Province,
        worldMap: FEWorldMap,
        context: CanvasRenderingContext2D,
        xOffset: number,
        isRed: boolean,
        preciseEdge?: boolean,
    ) {
        const { provinceToState, provinceToStrategicRegion, renderedProvincesById, topBar, viewPoint } = renderContext;
        const scale = viewPoint.scale;
        const viewMode = topBar.viewMode$.value;

        context.lineWidth = 2;
        for (const provinceEdge of province.edges) {
            if (!('path' in provinceEdge)) {
                continue;
            }

            if (provinceEdge.to > province.id) {
                continue;
            }

            const stateFromId = provinceToState[province.id];
            const stateToId = provinceToState[provinceEdge.to];

            const stateFromImpassable = worldMap.getStateById(stateFromId)?.impassable ?? false;
            const stateToImpassable = worldMap.getStateById(stateToId)?.impassable ?? false;

            const impassable = provinceEdge.type === 'impassable' || stateFromImpassable !== stateToImpassable;
            const paths = provinceEdge.path;
            
            if ((impassable || (paths.length === 0 && provinceEdge.type !== 'impassable')) !== isRed) {
                continue;
            }

            const strategicRegionFromId = provinceToStrategicRegion[province.id];
            const strategicRegionToId = provinceToStrategicRegion[provinceEdge.to];

            if (!impassable && paths.length > 0) {
                if (viewMode === 'state') {
                    if (stateFromId === stateToId && (stateFromId !== undefined || strategicRegionFromId === strategicRegionToId)) {
                        continue;
                    }
                } else if (viewMode === 'country') {
                    const ownerFrom = solveWithCondition(worldMap.getStateById(stateFromId)?.owner, topBar.selectedConditions$.value);
                    const ownerTo = solveWithCondition(worldMap.getStateById(stateToId)?.owner, topBar.selectedConditions$.value);
                    if (ownerFrom === ownerTo) {
                        continue;
                    }
                } else if (viewMode === 'strategicregion') {
                    if (strategicRegionFromId === strategicRegionToId) {
                        continue;
                    }
                }
            }

            for (const path of paths) {
                if (path.length === 0) {
                    continue;
                }

                context.moveTo(viewPoint.convertX(path[0].x + xOffset), viewPoint.convertY(path[0].y));
                for (let j = 0; j < path.length; j++) {
                    if (!preciseEdge && scale <= 4 && j % (scale < 1 ? Math.floor(10 / scale) : 6 - scale) !== 0 && !isCriticalPoint(path, j)) {
                        continue;
                    }
                    const pos = path[j];
                    context.lineTo(viewPoint.convertX(pos.x + xOffset), viewPoint.convertY(pos.y));
                }
            }

            if (paths.length === 0 && provinceEdge.type !== 'impassable') {
                const toProvince = renderedProvincesById[provinceEdge.to];
                const [startPoint, endPoint] = findNearestPoints(provinceEdge.start, provinceEdge.stop, province, toProvince);

                context.moveTo(viewPoint.convertX(startPoint.x + xOffset), viewPoint.convertY(startPoint.y));
                context.lineTo(viewPoint.convertX(endPoint.x + xOffset), viewPoint.convertY(endPoint.y));
            }
        }
    }

    private static renderSupplyRelated(
        renderContext: RenderContext,
        worldMap: FEWorldMap,
        context: CanvasRenderingContext2D,
        xOffset: number
    ): void {
        const { renderedProvincesById, viewPoint } = renderContext;
        
        context.strokeStyle = 'rgb(200, 0, 0)';
        worldMap.forEachRailway(railway => {
            if (railway.provinces.every(id => !renderedProvincesById[id])) {
                return;
            }

            context.beginPath();
            context.lineWidth = Math.min(10, 2 * railway.level);
            let hasProvince = false;
            for (let i = 0; i < railway.provinces.length; i++) {
                const province = worldMap.getProvinceById(railway.provinces[i]);
                if (province) {
                    if (!hasProvince) {
                        context.moveTo(viewPoint.convertX(province.centerOfMass.x + xOffset), viewPoint.convertY(province.centerOfMass.y));
                    } else {
                        context.lineTo(viewPoint.convertX(province.centerOfMass.x + xOffset), viewPoint.convertY(province.centerOfMass.y));
                    }
                    hasProvince = true;
                } else {
                    context.stroke();
                    hasProvince = false;
                }
            }
            if (hasProvince) {
                context.stroke();
            }
        });

        context.fillStyle = 'rgb(200, 0, 0)';
        const size = Math.min(30, viewPoint.scale * 10);
        const renderedSupplyNodes: Record<number, boolean> = {};
        worldMap.forEachSupplyNode(supplyNode => {
            const province = renderedProvincesById[supplyNode.province];
            if (province) {
                renderedSupplyNodes[province.id] = true;
                const x = viewPoint.convertX(province.centerOfMass.x + xOffset);
                const y = viewPoint.convertY(province.centerOfMass.y);
                context.fillRect(x - size / 2, y - size / 2, size, size);
            }
        });
        worldMap.forEachState(state => {
            for (const [provinceIdText, buildings] of Object.entries(state.provinceBuildings)) {
                if ((buildings?.supply_node ?? 0) <= 0) {
                    continue;
                }
                const provinceId = parseInt(provinceIdText, 10);
                if (renderedSupplyNodes[provinceId]) {
                    continue;
                }
                const province = renderedProvincesById[provinceId];
                if (province) {
                    const x = viewPoint.convertX(province.centerOfMass.x + xOffset);
                    const y = viewPoint.convertY(province.centerOfMass.y);
                    context.fillRect(x - size / 2, y - size / 2, size, size);
                }
            }
        });
    }

    private static renderRivers(
        renderContext: RenderContext,
        worldMap: FEWorldMap,
        context: CanvasRenderingContext2D,
        xOffset: number
    ): void {
        const { viewPoint, topBar } = renderContext;
        const showRiverWarning = topBar.colorSet$.value === 'warnings' && topBar.warningFilter.selectedValues$.value.includes('river');

        const riverColors: string[] = [
            'rgb(0, 255, 0)',
            'rgb(255, 0, 0)',
            'rgb(255, 252, 0)',
            'rgb(0, 225, 255)',
            'rgb(0, 200, 255)',
            'rgb(0, 150, 255)',
            'rgb(0, 100, 255)',
            'rgb(0, 0, 255)',
            'rgb(0, 0, 255)',
            'rgb(0, 0, 200)',
            'rgb(0, 0, 150)',
            'rgb(0, 0, 100)',
        ];

        const warningColor = toColor(waterWarning);

        for (let i = 0; i < worldMap.rivers.length; i++) {
            const river = worldMap.rivers[i];
            if (!viewPoint.bboxInView(river.boundingBox, xOffset)) {
                continue;
            }

            const hasWarning = showRiverWarning && worldMap.getRiverWarnings(i).length > 0;
            for (const key in river.colors) {
                const index = parseInt(key, 10);
                const x = index % river.boundingBox.w + river.boundingBox.x;
                const y = Math.floor(index / river.boundingBox.w) + river.boundingBox.y;
                const color = river.colors[key];
                context.fillStyle = hasWarning && color >= 3 ? warningColor : riverColors[color];
                context.fillRect(viewPoint.convertX(x + xOffset), viewPoint.convertY(y), viewPoint.scale, viewPoint.scale);
            }
        }
    }

    private static renderDemilitarizedZones(
        renderContext: RenderContext,
        worldMap: FEWorldMap,
        context: CanvasRenderingContext2D,
        xOffset: number,
    ): void {
        const pattern = renderContext.demilitarizedZonePattern;
        if (!pattern) {
            return;
        }
        context.fillStyle = pattern;
        const renderedProvinces = renderContext.renderedProvincesByOffset[xOffset] ?? [];
        for (const province of renderedProvinces) {
            const state = worldMap.getStateById(renderContext.provinceToState[province.id]);
            if (state?.demilitarized) {
                Renderer.renderProvince(renderContext.viewPoint, context, province, renderContext.viewPoint.scale, xOffset);
            }
        }
    }

    private static renderProvince(
        viewPoint: ViewPoint,
        context: CanvasRenderingContext2D,
        province: Province,
        scale?: number,
        xOffset: number = 0,
        overwriteRenderPrecision?: number
    ): void {
        scale = scale ?? viewPoint.scale;
        const renderPrecisionBase = 2;
        const renderPrecision = 
            scale < 1 ? Math.pow(2, Math.floor(Math.log2((1 / scale))) + (overwriteRenderPrecision !== undefined ? 0 : renderPrecisionBase)) :
            overwriteRenderPrecision ?? (scale <= renderPrecisionBase ? Math.pow(2, renderPrecisionBase + 1 - Math.round(scale)) : 1);
        const renderPrecisionMask = renderPrecision - 1;
        const renderPrecisionOffset = (renderPrecision - 1) / 2;
        for (const zone of province.coverZones) {
            if (zone.w < renderPrecision) {
                if ((zone.x & renderPrecisionMask) === 0 && (zone.y & renderPrecisionMask) === 0) {
                    context.fillRect(
                        viewPoint.convertX(zone.x + xOffset - renderPrecisionOffset),
                        viewPoint.convertY(zone.y - renderPrecisionOffset),
                        renderPrecision * scale,
                        renderPrecision * scale);
                }
            } else {
                context.fillRect(
                    viewPoint.convertX(zone.x + xOffset - renderPrecisionOffset),
                    viewPoint.convertY(zone.y - renderPrecisionOffset),
                    zone.w * scale,
                    zone.h * scale);
            }
        }
    }

    private renderProvince(context: CanvasRenderingContext2D, province: Province, scale?: number, xOffset: number = 0): void {
        Renderer.renderProvince(this.viewPoint, context, province, scale, xOffset);
    }

    private registerCanvasEventHandlers() {
        this.addSubscription(fromEvent<MouseEvent>(this.mainCanvas, 'mousemove').subscribe((e) => {
            this.cursorX = e.pageX;
            this.cursorY = e.pageY;
            this.renderCanvas();
        }));
    }

    private renderHoverProvince(province: Province, worldMap: FEWorldMap, renderAdjacent: boolean = true) {
        const backCanvasContext = this.backCanvasContext;
        const viewPoint = this.viewPoint;
        backCanvasContext.fillStyle = 'rgba(255, 255, 255, 0.7)';
        this.renderAllOffsets(province.boundingBox, worldMap.width, xOffset =>
            this.renderProvince(backCanvasContext, province, viewPoint.scale, xOffset));

        if (!renderAdjacent) {
            return;
        }

        for (const adjecent of province.edges) {
            const adjecentNumber = adjecent.to;
            if (adjecentNumber === -1 || adjecent.type === 'impassable') {
                continue;
            }
            const adjecentProvince = worldMap.getProvinceById(adjecentNumber);
            if (adjecentProvince) {
                backCanvasContext.fillStyle = 'rgba(255, 255, 255, 0.3)';
                this.renderAllOffsets(adjecentProvince.boundingBox, worldMap.width, xOffset =>
                    this.renderProvince(backCanvasContext, adjecentProvince, viewPoint.scale, xOffset));
            }
        }
    }

    private renderSelectedProvince(province: Province, worldMap: FEWorldMap) {
        this.backCanvasContext.fillStyle = 'rgba(128, 255, 128, 0.7)';
        this.renderAllOffsets(province.boundingBox, worldMap.width, xOffset =>
            this.renderProvince(this.backCanvasContext, province, this.viewPoint.scale, xOffset));
    }

    private renderProvinceTooltip(province: Province, worldMap: FEWorldMap, selectedConditions: ConditionItem[]) {
        const stateObject = worldMap.getStateByProvinceId(province.id);
        const strategicRegion = worldMap.getStrategicRegionByProvinceId(province.id);
        const railwayLevel = worldMap.getRailwayLevelByProvinceId(province.id);
        const provinceBuildings = stateObject?.provinceBuildings[province.id];
        const supplyNode = worldMap.getSupplyNodeByProvinceId(province.id) || (provinceBuildings?.supply_node ?? 0) > 0;
        const vp = stateObject?.victoryPoints[province.id];
        const owner = solveWithCondition(stateObject?.owner, selectedConditions);
        const controller = solveWithCondition(stateObject?.controller, selectedConditions);

        this.renderTooltip(`
${stateObject?.impassable ? '|r|' + feLocalize('worldmap.tooltip.impassable', 'Impassable') : ''}
${feLocalize('worldmap.tooltip.province', 'Province')}=${province.id}
${vp ? `${feLocalize('worldmap.tooltip.victorypoint', 'Victory point')}=${vp}` : ''}
${stateObject ? `
${feLocalize('worldmap.tooltip.state', 'State')}=${stateObject.id}${stateObject.localisedName && stateObject.localisedName !== stateObject.name ? ` (${stateObject.localisedName})` : ''}`: ''
}
${railwayLevel ? `
${feLocalize('worldmap.tooltip.railwaylevel', 'Railway level')}=${railwayLevel}
` : ''}
${supplyNode ? `
${feLocalize('worldmap.tooltip.supplynode', 'Supply node')}=true
` : ''}
${strategicRegion ? `
${feLocalize('worldmap.tooltip.strategicregion', 'Strategic region')}=${strategicRegion.id}
`: ''
}
${stateObject ? `
${feLocalize('worldmap.tooltip.owner', 'Owner')}=${owner ?? ''}
${controller && owner !== controller ? `${feLocalize('worldmap.tooltip.controller', 'Controller')}=${controller}` : ''}
${stateObject.demilitarized ? feLocalize('worldmap.tooltip.demilitarized', 'Demilitarized') + '=true' : ''}
${feLocalize('worldmap.tooltip.coreof', 'Core of')}=${solveWithConditionAsSet(stateObject.cores, selectedConditions).join(',')}
${formatTooltipLine('worldmap.tooltip.claimby', 'Claim by', solveWithConditionAsSet(stateObject.claimBy, selectedConditions).join(','))}
${feLocalize('worldmap.tooltip.manpower', 'Manpower')}=${toCommaDivideNumber(stateObject.manpower)}
${feLocalize('worldmap.tooltip.localsupplies', 'Local supplies')}=${stateObject.localSupplies}
${feLocalize('worldmap.tooltip.buildingsmaxlevelfactor', 'Buildings max level factor')}=${stateObject.buildingsMaxLevelFactor}
${formatTooltipLine('worldmap.tooltip.buildings', 'Buildings', formatNumberMap(stateObject.buildings))}
${formatTooltipLine('worldmap.tooltip.provincebuildings', 'Province buildings', formatNumberMap(provinceBuildings))}
${formatTooltipLine('worldmap.tooltip.datedhistory', 'Dated history', formatDatedHistorySummary(stateObject))}` : ''
}
${feLocalize('worldmap.tooltip.type', 'Type')}=${province.type}
${feLocalize('worldmap.tooltip.terrain', 'Terrain')}=${province.terrain}
${strategicRegion && strategicRegion.navalTerrain ? `
${feLocalize('worldmap.tooltip.navalterrain', 'Naval terrain')}=${strategicRegion.navalTerrain}
`: ''
}
${feLocalize('worldmap.tooltip.coastal', 'Coastal')}=${province.coastal}
${feLocalize('worldmap.tooltip.continent', 'Continent')}=${province.continent !== 0 ? `${worldMap.continents[province.continent]}(${province.continent})` : '0'}
${feLocalize('worldmap.tooltip.adjacencies', 'Adjecencies')}=${province.edges.filter(e => e.type !== 'impassable' && e.to !== -1).map(e => e.to).join(',')}
${worldMap.getProvinceWarnings(province, stateObject, strategicRegion).map(v => '|r|' + v).join('\n')}`
        );
    }

    private renderLoadingText(text: string) {
        const backCanvasContext = this.backCanvasContext;
        backCanvasContext.font = '12px sans-serif';
        const mesurement = backCanvasContext.measureText(text);
        backCanvasContext.fillStyle = 'black';
        backCanvasContext.fillRect(0, topBarHeight, 20 + mesurement.width, 32);
        backCanvasContext.fillStyle = 'white';
        backCanvasContext.textAlign = 'start';
        backCanvasContext.textBaseline = 'top';
        backCanvasContext.fillText(text, 10, 10 + topBarHeight);
    }

    private renderProvinceHoverSelection(worldMap: FEWorldMap) {
        let province = worldMap.getProvinceById(this.topBar.selectedProvinceId$.value);
        if (province) {
            this.renderSelectedProvince(province, worldMap);
        }
        province = worldMap.getProvinceById(this.topBar.hoverProvinceId$.value);
        if (province) {
            if (this.topBar.selectedProvinceId$.value !== this.topBar.hoverProvinceId$.value && this.isMouseHighlightVisible()) {
                this.renderHoverProvince(province, worldMap);
            }
            if (this.isTooltipVisible()) {
                this.renderProvinceTooltip(province, worldMap, this.topBar.selectedConditions$.value);
            }
        }
    }

    private renderStateHoverSelection(worldMap: FEWorldMap) {
        const hover = worldMap.getStateById(this.topBar.hoverStateId$.value);
        this.renderHoverSelection(worldMap, hover, worldMap.getStateById(this.topBar.selectedStateId$.value));
        hover && this.isTooltipVisible() && this.renderStateTooltip(hover, worldMap, this.topBar.selectedConditions$.value);
    }

    private renderCountryHoverSelection(worldMap: FEWorldMap) {
        const getCountryRegion = (tag: string | undefined): { provinces: number[] } | undefined => {
            if (!tag) {
                return undefined;
            }
            const provinces: number[] = [];
            worldMap.forEachState(state => {
                if (solveWithCondition(state.owner, this.topBar.selectedConditions$.value) === tag) {
                    provinces.push(...state.provinces);
                }
                return false;
            });
            return { provinces };
        };
        const hoverTag = this.topBar.hoverCountryTag$.value;
        this.renderHoverSelection(worldMap, getCountryRegion(hoverTag), getCountryRegion(this.topBar.selectedCountryTag$.value));
        if (hoverTag && this.isTooltipVisible()) {
            const stateIds: number[] = [];
            worldMap.forEachState(state => {
                if (solveWithCondition(state.owner, this.topBar.selectedConditions$.value) === hoverTag) {
                    stateIds.push(state.id);
                }
                return false;
            });
            this.renderCountryTooltip(worldMap.getCountryByTag(hoverTag), hoverTag, stateIds);
        }
    }

    private renderCountryTooltip(country: Country | undefined, tag: string, stateIds: number[]): void {
        this.renderTooltip(`
${feLocalize('worldmap.tooltip.country', 'Country')}=${tag}${country?.localisedName && country.localisedName !== tag ? ` (${country.localisedName})` : ''}
${feLocalize('worldmap.tooltip.states', 'States')}=${stateIds.join(',')}`);
    }

    private renderStrategicRegionHoverSelection(worldMap: FEWorldMap) {
        const hover = worldMap.getStrategicRegionById(this.topBar.hoverStrategicRegionId$.value);
        this.renderHoverSelection(worldMap, hover, worldMap.getStrategicRegionById(this.topBar.selectedStrategicRegionId$.value));
        hover && this.isTooltipVisible() && this.renderStrategicRegionTooltip(hover, worldMap);
    }

    private renderHoverSelection(worldMap: FEWorldMap, hover: { provinces: number[] } | undefined, selected: { provinces: number[] } | undefined) {
        if (selected) {
            for (const provinceId of selected.provinces) {
                const province = worldMap.getProvinceById(provinceId);
                if (province) {
                    this.renderSelectedProvince(province, worldMap);
                }
            }
        }

        if (hover && this.isMouseHighlightVisible() && hover !== selected) {
            for (const provinceId of hover.provinces) {
                const province = worldMap.getProvinceById(provinceId);
                if (province) {
                    this.renderHoverProvince(province, worldMap, false);
                }
            }
        }
    }

    private renderStateTooltip(state: State, worldMap: FEWorldMap, selectedConditions: ConditionItem[]) {
        const owner = solveWithCondition(state.owner, selectedConditions);
        const controller = solveWithCondition(state.controller, selectedConditions);
        this.renderTooltip(`
${state.impassable ? '|r|' + feLocalize('worldmap.tooltip.impassable', 'Impassable') : ''}
${feLocalize('worldmap.tooltip.state', 'State')}=${state.id}${state.localisedName && state.localisedName !== state.name ? ` (${state.localisedName})` : ''}
${feLocalize('worldmap.tooltip.owner', 'Owner')}=${owner ?? ''}
${controller && owner !== controller ? `${feLocalize('worldmap.tooltip.controller', 'Controller')}=${controller}` : ''}
${state.demilitarized ? feLocalize('worldmap.tooltip.demilitarized', 'Demilitarized') + '=true' : ''}
${feLocalize('worldmap.tooltip.coreof', 'Core of')}=${solveWithConditionAsSet(state.cores, selectedConditions).join(',')}
${formatTooltipLine('worldmap.tooltip.claimby', 'Claim by', solveWithConditionAsSet(state.claimBy, selectedConditions).join(','))}
${feLocalize('worldmap.tooltip.manpower', 'Manpower')}=${toCommaDivideNumber(state.manpower)}
${feLocalize('worldmap.tooltip.category', 'Category')}=${state.category}
${feLocalize('worldmap.tooltip.localsupplies', 'Local supplies')}=${state.localSupplies}
${feLocalize('worldmap.tooltip.buildingsmaxlevelfactor', 'Buildings max level factor')}=${state.buildingsMaxLevelFactor}
${formatTooltipLine('worldmap.tooltip.buildings', 'Buildings', formatNumberMap(state.buildings))}
${formatTooltipLine('worldmap.tooltip.provincebuildings', 'Province buildings', formatProvinceBuildingsSummary(state))}
${formatTooltipLine('worldmap.tooltip.datedhistory', 'Dated history', formatDatedHistorySummary(state))}
${feLocalize('worldmap.tooltip.provinces', 'Provinces')}=${state.provinces.join(',')}
${worldMap.getStateWarnings(state).map(v => '|r|' + v).join('\n')}`,
            (width, height) => {
                const { width: w, height: h } = Renderer.getResourcesSize(state);
                return { width: Math.max(width, w), height: height + h };
            },
            (x, y) => {
                Renderer.renderResources(this.backCanvasContext, state, x, y);
            });
    }

    private renderStrategicRegionTooltip(strategicRegion: StrategicRegion, worldMap: FEWorldMap) {
        this.renderTooltip(`
${feLocalize('worldmap.tooltip.strategicregion', 'Strategic region')}=${strategicRegion.id}${strategicRegion.localisedName && strategicRegion.localisedName !== strategicRegion.name ? ` (${strategicRegion.localisedName})` : ''}
${strategicRegion.navalTerrain ? `
${feLocalize('worldmap.tooltip.navalterrain', 'Naval terrain')}=${strategicRegion.navalTerrain}
`: ''
}
${formatTooltipLine('worldmap.tooltip.staticmodifiers', 'Static modifiers', formatNumberMap(strategicRegion.staticModifiers))}
${formatTooltipLine('worldmap.tooltip.weather', 'Weather', formatWeatherSummary(strategicRegion))}
${feLocalize('worldmap.tooltip.provinces', 'Provinces')}=${strategicRegion.provinces.join(',')}
${worldMap.getStrategicRegionWarnings(strategicRegion).map(v => '|r|' + v).join('\n')}`);
    }

    private renderTooltip(tooltip: string, sizeCallback?: (width: number, height: number) => {width: number, height: number}, renderCallback?: (x: number, y: number) => void) {
        const backCanvasContext = this.backCanvasContext;
        const cursorX = this.cursorX;
        const cursorY = this.cursorY;

        let mapX = this.viewPoint.convertBackX(cursorX);
        if (this.loader.worldMap.width > 0 && mapX >= this.loader.worldMap.width) {
            mapX -= this.loader.worldMap.width;
        }
        const mapY = this.viewPoint.convertBackY(cursorY);

        tooltip = `(${mapX}, ${mapY})\nX=${mapX}, Z=${this.loader.worldMap.height - 1 - mapY}\n` + tooltip;

        const colorPrefix = /^\|r\|/;
        const regex = /(\n)|((?:\|r\|)?(?:.{40,59}[, ]|.{60}))/g;
        const text = tooltip.trim()
            .split(regex)
            .map((v, i, a) => {
                if (!v?.trim() || colorPrefix.test(v)) {
                    return v;
                }
                for (let j = i - 1; j >= 0; j--) {
                    if (!a[j] || a[j] === '\n') {
                        return v;
                    }
                    const match = colorPrefix.exec(a[j]);
                    if (match) {
                        return match[0] + v;
                    }
                }
                return v;
            })
            .filter(v => v?.trim());

        const fontSize = 14;
        let toolTipOffsetX = 10;
        let toolTipOffsetY = 10;
        const marginX = 10;
        const marginY = 10;
        const linePadding = 3;

        backCanvasContext.font = `${fontSize}px sans-serif`;
        backCanvasContext.textAlign = 'start';
        let width = max(text.map(t => backCanvasContext.measureText(t).width)) ?? 0;
        let height = fontSize * text.length + linePadding * (text.length - 1);

        if (cursorX + toolTipOffsetX + width + 2 * marginX > this.canvasWidth) {
            toolTipOffsetX = -10 - (width + 2 * marginX);
        }
        
        if (cursorY + toolTipOffsetY + height + 2 * marginY > this.canvasHeight) {
            toolTipOffsetY = -10 - (height + 2 * marginY);
        }
        backCanvasContext.strokeStyle = '#7F7F7F';
        backCanvasContext.fillStyle = 'white';
        backCanvasContext.textBaseline = 'top';

        if (sizeCallback) {
            const result = sizeCallback(width, height);
            width = result.width;
            height = result.height;
        }

        backCanvasContext.fillRect(cursorX + toolTipOffsetX, cursorY + toolTipOffsetY, width + 2 * marginX, height + 2 * marginY);
        backCanvasContext.strokeRect(cursorX + toolTipOffsetX, cursorY + toolTipOffsetY, width + 2 * marginX, height + 2 * marginY);

        text.forEach((t, i) => {
            backCanvasContext.fillStyle = 'black';
            if (t.startsWith('|r|')) {
                backCanvasContext.fillStyle = 'red';
                t = t.substring(3);
            }
            t = t.trim();
            backCanvasContext.fillText(t, cursorX + toolTipOffsetX + marginX, cursorY + toolTipOffsetY + marginY + i * (fontSize + linePadding));
        });

        backCanvasContext.fillStyle = 'black';
        if (renderCallback) {
            renderCallback(cursorX + toolTipOffsetX + marginX, cursorY + toolTipOffsetY + marginY + text.length * (fontSize + linePadding));
        }
    }

    private static renderAllOffsets(viewPoint: ViewPoint, boundingBox: Zone, step: number, callback: (xOffset: number) => void, minimalRenderCount: number = 1) {
        let xOffset = 0;
        let i = 0;
        let inView = viewPoint.bboxInView(boundingBox, xOffset);
        while (inView || i < minimalRenderCount) {
            if (inView) {
                callback(xOffset);
            }
            if (step <= 0) {
                return;
            }
            xOffset += step;
            i++;
            inView = viewPoint.bboxInView(boundingBox, xOffset);
        }
    }

    private renderAllOffsets(boundingBox: Zone, step: number, callback: (xOffset: number) => void, minimalRenderCount: number = 1) {
        Renderer.renderAllOffsets(this.viewPoint, boundingBox, step, callback, minimalRenderCount);
    }

    private static getResourcesSize(state: State, scale: number = 1, labelWidth: number = 30): { width: number, height: number } {
        let fullWidth = 0;
        let maxHeight = 0;
        for (const resource in state.resources) {
            if (!state.resources[resource]) {
                continue;
            }
            const image = Renderer.getLoadedResourceImage(resource);
            if (image) {
                maxHeight = Math.max(maxHeight, image.naturalHeight * scale);
                fullWidth += image.naturalWidth * scale;
            } else {
                maxHeight = Math.max(maxHeight, 24 * scale);
                fullWidth += 24 * scale;
            }
            fullWidth += labelWidth;
        }
        return { width: fullWidth, height: maxHeight };
    }

    private static renderResources(context: CanvasRenderingContext2D, state: State, x: number, y: number, scale: number = 1, labelWidth: number = 30) {
        context.textAlign = 'center';
        context.textBaseline = 'middle';
        for (const resource in state.resources) {
            const resourceNumber = state.resources[resource];
            if (!resourceNumber) {
                continue;
            }

            const image = Renderer.getLoadedResourceImage(resource);
            if (image) {
                context.drawImage(image, x, y, image.naturalWidth * scale, image.naturalHeight * scale);
                context.fillText(resourceNumber.toString(), x + (image?.naturalWidth ?? 0) * scale + labelWidth / 2, y + Math.max(0, image?.naturalHeight ?? 0) * scale / 2);
                x += (image?.naturalWidth ?? 0) * scale + labelWidth;
            } else {
                context.fillStyle = 'gray';
                context.fillRect(x, y, 24 * scale, 24 * scale);
                context.fillText(resourceNumber.toString(), x + 24 * scale + labelWidth / 2, y + 24 * scale / 2);
                x += 24 * scale + labelWidth;
            }
        }
    }

    private static getLoadedResourceImage(resource: string): HTMLImageElement | undefined {
        return Renderer.resourceImages.getLoaded(resource);
    }
}

function solveWithCondition<T>(value: WithCondition<T>[] | undefined, selectedConditions: ConditionItem[]): T | undefined {
    return value?.find(o => applyCondition(o.condition, selectedConditions))?.value;
}

function solveWithConditionAsSet<T>(value: WithCondition<T>[] | undefined, selectedConditions: ConditionItem[]): T[] {
    return value?.filter(o => applyCondition(o.condition, selectedConditions)).map(o => o.value) ?? [];
}

function renderLocalisedLabel(
    context: CanvasRenderingContext2D,
    localisedName: string | undefined,
    fallback: string,
    x: number,
    y: number,
    topBar: TopBar,
): void {
    if (localisedName && localisedName !== fallback && topBar.display.selectedValues$.value.includes('localisedlabel')) {
        context.fillText(localisedName, x, y - 5);
        context.fillText(fallback, x, y + 5);
    } else {
        context.fillText(fallback, x, y);
    }
}

function createSlashPattern(): HTMLCanvasElement {
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d')!;
    const size = 14;
    canvas.width = size;
    canvas.height = size;
    context.strokeStyle = '#ff0000';
    context.lineWidth = 1;
    context.beginPath();
    context.moveTo(0, size / 2);
    context.lineTo(size / 2, 0);
    context.stroke();
    context.beginPath();
    context.moveTo(size / 2, size);
    context.lineTo(size, size / 2);
    context.stroke();
    return canvas;
}

function toColor(colorNum: number) {
    return '#' + padStart(colorNum.toString(16), 6, '0');
}

function findNearestPoints(start: Point | undefined, end: Point | undefined, a: Province, b: Province | undefined): [Point, Point] {
    if (start && end) { return [start, end]; }
    if (!b) { return [bboxCenter(a.boundingBox), bboxCenter(a.boundingBox)]; };
    if (!start) { const t = start, u = a; start = end; a = b; end = t; b = u; }
    if (!start) {
        let nearestPair: [Point, Point] | undefined = undefined;
        let nearestPairDistance = 1e10;
        for (const ape of a.edges) {
            for (const ap of ape.path) {
                for (const app of ap) {
                    for (const bpe of b.edges) {
                        for (const bp of bpe.path) {
                            for (const bpp of bp) {
                                const disSqr = distanceSqr(app, bpp);
                                if (disSqr < nearestPairDistance) {
                                    nearestPairDistance = disSqr;
                                    nearestPair = [app, bpp];
                                }
                            }
                        }
                    }
                }
            }
        }
        return nearestPair ?? [bboxCenter(a.boundingBox), bboxCenter(a.boundingBox)];
    } else {
        let nearestPair: [Point, Point] | undefined = undefined;
        let nearestPairDistance = 1e10;
        for (const bpe of b.edges) {
            for (const bp of bpe.path) {
                for (const bpp of bp) {
                    const disSqr = distanceSqr(start, bpp);
                    if (disSqr < nearestPairDistance) {
                        nearestPairDistance = disSqr;
                        nearestPair = [start, bpp];
                    }
                }
            }
        }
        return nearestPair ?? [bboxCenter(a.boundingBox), bboxCenter(a.boundingBox)];
    }
}

function getColorByColorSet(
    colorSet: ColorSet,
    province: Province,
    worldMap: FEWorldMap,
    renderContext: RenderContext
): number {
    const { provinceToState,
        provinceToStrategicRegion,
        topBar } = renderContext;
    switch (colorSet) {
        case 'provincetype':
            return (province.type === 'land' ? 0x007F00 : province.type === 'lake' ? 0x00FFFF : 0x00007F) | (province.coastal ? 0x7F0000 : 0);
        case 'owner':
            {
                const stateId = provinceToState[province.id];
                const owner = solveWithCondition(worldMap.getStateById(stateId)?.owner, renderContext.topBar.selectedConditions$.value);
                return worldMap.getCountryByTag(owner)?.color ?? defaultColor(province);
            }
        case 'controller':
            {
                const stateId = provinceToState[province.id];
                const state = worldMap.getStateById(stateId);
                const controller = solveWithCondition(state?.controller, renderContext.topBar.selectedConditions$.value) ??
                    solveWithCondition(state?.owner, renderContext.topBar.selectedConditions$.value);
                return worldMap.getCountryByTag(controller)?.color ?? defaultColor(province);
            }
        case 'terrain':
            {
                if (renderContext.extraState === undefined) {
                    renderContext.extraState = arrayToMap(worldMap.terrains, 'name');
                }

                const navalTerrain = province.type === 'land' ? undefined : worldMap.getStrategicRegionById(provinceToStrategicRegion[province.id])?.navalTerrain;
                return (renderContext.extraState as Record<string, Terrain | undefined>)[navalTerrain ?? province.terrain]?.color ?? 0;
            }
        case 'statecategory':
            {
                const stateId = provinceToState[province.id];
                return worldMap.getStateById(stateId)?.categoryColor ?? defaultColor(province);
            }
        case 'continent':
            if (renderContext.extraState === undefined) {
                let continent = 0;
                worldMap.forEachProvince(p => (p.continent > continent ? continent = p.continent : 0, false));
                renderContext.extraState = avoidPowerOf2(continent + 1);
            }
            return province.continent !== 0 ? valueAndMaxToColor(province.continent + 1, renderContext.extraState) : defaultColor(province);
        case 'stateid':
            {
                if (renderContext.extraState === undefined) {
                    renderContext.extraState = avoidPowerOf2(worldMap.statesCount);
                }
                const stateId = provinceToState[province.id];
                return stateId !== undefined ? valueAndMaxToColor(stateId < 0 ? 0 : stateId, renderContext.extraState) : defaultColor(province);
            }
        case 'warnings':
            {
                const isLand = province.type === 'land';
                const viewMode = topBar.viewMode$.value;
                const warningFilter = topBar.warningFilter.selectedValues$.value;
                const stateId = provinceToState[province.id];
                const state = worldMap.getStateById(stateId);
                const strategicRegion = worldMap.getStrategicRegionById(provinceToStrategicRegion[province.id]);
                return worldMap.getProvinceWarnings(
                        viewMode !== "warnings" || warningFilter.includes('province') ? province : undefined,
                        viewMode !== "warnings" || warningFilter.includes('state') ? state : undefined,
                        viewMode !== "warnings" || warningFilter.includes('strategicregion') ? strategicRegion : undefined
                    ).length > 0 ?
                    (isLand ? landWarning : waterWarning) :
                    (isLand ? landNoWarning : waterNoWarning);
            }
        case 'manpower':
            {
                if (province.type === 'sea') {
                    return defaultColor(province);
                }

                if (renderContext.extraState === undefined) {
                    let maxManpower = 0;
                    worldMap.forEachState(state => (state.manpower > maxManpower ? maxManpower = state.manpower : 0, false));
                    renderContext.extraState = maxManpower;
                }

                const stateId = provinceToState[province.id];
                const state = worldMap.getStateById(stateId);
                const value = manpowerHandler(state?.manpower ?? 0) / manpowerHandler(renderContext.extraState);
                return valueToColorGYR(value);
            }
        case 'victorypoint':
            {
                if (renderContext.extraState === undefined) {
                    let maxVictoryPoint = 0;
                    worldMap.forEachState(state => Object.values(state.victoryPoints).forEach(
                        vp => vp !== undefined && vp > maxVictoryPoint ? maxVictoryPoint = vp: 0));
                    renderContext.extraState = maxVictoryPoint;
                }

                const stateId = provinceToState[province.id];
                const state = worldMap.getStateById(stateId);
                const victoryPoints = state?.victoryPoints[province.id] ?? 0;
                const value = victoryPointsHandler(victoryPoints) / victoryPointsHandler(renderContext.extraState);
                return state === undefined ? 0x000080 : victoryPoints === 0 ? 0x008000 : valueToColorGYR(value);
            }
        case 'resources':
            {
                if (province.type === 'sea') {
                    return defaultColor(province);
                }

                if (renderContext.extraState === undefined) {
                    let maxResources = 0;
                    worldMap.forEachState(state => {
                        const numResources = Object.values(state.resources).reduce<number>((p, c) => p + (c ?? 0), 0);
                        if (numResources > maxResources) {
                            maxResources = numResources;
                        }
                        return false;
                    });
                    renderContext.extraState = maxResources;
                }

                const stateId = provinceToState[province.id];
                const state = worldMap.getStateById(stateId);
                const numResources = state ? Object.values(state.resources).reduce<number>((p, c) => p + (c ?? 0), 0) : 0;
                const value = resourcesHandler(numResources) / resourcesHandler(renderContext.extraState);
                return valueToColorGYR(value);
            }
        case 'strategicregionid':
            {
                if (renderContext.extraState === undefined) {
                    renderContext.extraState = avoidPowerOf2(worldMap.strategicRegionsCount);
                }
                const strategicRegionId = provinceToStrategicRegion[province.id];
                return valueAndMaxToColor(strategicRegionId === undefined || strategicRegionId < 0 ? 0 : strategicRegionId, renderContext.extraState);
            }
        case 'localsupplies':
            {
                if (province.type === 'sea') {
                    return defaultColor(province);
                }

                if (renderContext.extraState === undefined) {
                    let maxLocalSupplies = 0;
                    worldMap.forEachState(state => (state.localSupplies > maxLocalSupplies ? maxLocalSupplies = state.localSupplies: 0, false));
                    renderContext.extraState = maxLocalSupplies;
                }

                const stateId = provinceToState[province.id];
                const state = worldMap.getStateById(stateId);
                const maxLocalSupplies = renderContext.extraState;
                const value = maxLocalSupplies > 0 ? (state?.localSupplies ?? 0) / maxLocalSupplies : 0;
                return valueToColorGYR(value);
            }
        default:
            return province.color;
    }
}

function manpowerHandler(manpower: number): number {
    if (manpower < 0) {
        manpower = 0;
    }
    return Math.pow(manpower, 0.2);
}

function victoryPointsHandler(victoryPoints: number): number {
    if (victoryPoints < 0) {
        victoryPoints = 0;
    }
    return Math.pow(victoryPoints, 0.5);
}

function resourcesHandler(resources: number): number {
    if (resources < 0) {
        resources = 0;
    }
    return Math.pow(resources, 0.2);
}

function valueToColorRYG(value: number): number {
    return value < 0.5 ? (0xFF0000 | (Math.floor(255 * 2 * value) << 8)) : (0xFF00 | (Math.floor(255 * 2 * (1 - value)) << 16));
}

function valueToColorGYR(value: number): number {
    return value < 0.5 ? (0xFF00 | (Math.floor(255 * 2 * value) << 16)) : (0xFF0000 | (Math.floor(255 * 2 * (1 - value)) << 8));
}

function valueToColorBCG(value: number): number {
    return value < 0.5 ? (0xFF | (Math.floor(255 * 2 * value) << 8)) : (0xFF00 | Math.floor(255 * 2 * (1 - value)));
}

function valueAndMaxToColor(value: number, max: number): number {
    return Math.floor(value * (0xFFFFFF / max));
}

function getHighConstrastColor(color: number): number {
    const r = (color >> 16) & 0xFF;
    const g = (color >> 8) & 0xFF;
    const b = color & 0xFF;
    return r * 0.7 + g * 2 + b * 0.3 > 3 * 0x7F ? 0 : 0xFFFFFF;
}

function avoidPowerOf2(value: number): number {
    const v = Math.log2(value);
    if (v > 0 && (v >>> 0) === v) {
        return value + 1;
    }

    return value;
}

function isCriticalPoint(path: Point[], index: number): boolean {
    return index === 0 || index === path.length - 1 ||
        (distanceHamming(path[index], path[index - 1]) > 2 && distanceHamming(path[index], path[index + 1]) > 2);
}

function formatTooltipLine(localizationKey: string, fallback: string, value: string | undefined): string {
    return value ? `${feLocalize(localizationKey, fallback)}=${value}` : '';
}

function formatNumberMap(values: Record<string, number | undefined> | undefined): string | undefined {
    if (!values) {
        return undefined;
    }

    const entries = Object.entries(values).filter(([, value]) => value !== undefined);
    return entries.length > 0 ? entries.map(([key, value]) => `${key}:${value}`).join(', ') : undefined;
}

function formatProvinceBuildingsSummary(state: State): string | undefined {
    const entries = Object.entries(state.provinceBuildings)
        .map(([province, buildings]) => {
            const summary = formatNumberMap(buildings);
            return summary ? `${province}(${summary})` : undefined;
        })
        .filter((v): v is string => !!v);
    return entries.length > 0 ? entries.slice(0, 8).join(', ') + (entries.length > 8 ? `, +${entries.length - 8}` : '') : undefined;
}

function formatDatedHistorySummary(state: State): string | undefined {
    if (state.datedHistory.length === 0) {
        return undefined;
    }

    const firstDates = state.datedHistory.slice(0, 5).map(h => h.date).join(', ');
    return `${state.datedHistory.length} (${firstDates}${state.datedHistory.length > 5 ? ', ...' : ''})`;
}

function formatWeatherSummary(strategicRegion: StrategicRegion): string | undefined {
    if (strategicRegion.weatherPeriods.length === 0) {
        return undefined;
    }

    const firstPeriods = strategicRegion.weatherPeriods.slice(0, 3).map(period => {
        const between = period.between ? `${period.between[0]}-${period.between[1]}` : '?';
        const weatherKeys = Object.entries(period.values)
            .filter(([, value]) => value !== undefined)
            .map(([key, value]) => `${key}:${Array.isArray(value) ? value.join('-') : value}`)
            .join(', ');
        return `${between}${weatherKeys ? ` ${weatherKeys}` : ''}`;
    }).join('; ');
    return `${strategicRegion.weatherPeriods.length} (${firstPeriods}${strategicRegion.weatherPeriods.length > 3 ? '; ...' : ''})`;
}

function defaultColor(province: Province) {
    return province.type === 'land' ? 0 : 0x1010B0;
}

function toCommaDivideNumber(value: number): string {
    return value.toString(10).replace(/(?<!^)(\d{3})(?=(?:\d{3})*$)/g, ',$1');
}
