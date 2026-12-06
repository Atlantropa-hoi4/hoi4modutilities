import { ConditionComplexExpr, ConditionItem } from "../../hoiformat/condition";
import { Token } from "../../hoiformat/hoiparser";
import { Warning } from "../../util/common";

export interface WorldMapData {
    width: number;
    height: number;
    provinces: (Province | undefined | null)[]; // count of provinces
    states: (State | undefined | null)[];
    countries: Country[];
    strategicRegions: (StrategicRegion | undefined | null)[];
    supplyAreas: (SupplyArea | undefined | null)[];
    railways: (Railway | undefined | null)[];
    supplyNodes: (SupplyNode | undefined | null)[];
    provincesCount: number;
    statesCount: number;
    countriesCount: number;
    strategicRegionsCount: number;
    supplyAreasCount: number;
    railwaysCount: number;
    supplyNodesCount: number;
    badProvincesCount: number; // will be * -1
    badStatesCount: number; // will be * -1;
    badStrategicRegionsCount: number;
    badSupplyAreasCount: number;
    continents: string[];
    terrains: Terrain[];
    resources: Resource[];
    countryLabels?: CountryLabelsData;
    rivers: River[];
    conditionExprs: ConditionItem[];
    bookmarks: Bookmark[];
    warnings: WorldMapWarning[];
    provinceDefinitionsFile: string | undefined;
}

export interface ProvinceBmp {
    width: number;
    height: number;
    colorByPosition: Uint32Array; // width * height
    colorToProvince: Record<number, ProvinceGraph>;
    provinces: ProvinceGraph[];
}

export interface ProvinceMap {
    width: number;
    height: number;
    colorByPosition: Uint32Array; // width * height
    provinces: (Province | undefined | null)[]; // count of provinces
    badProvincesCount: number;
    continents: string[];
    terrains: Terrain[];
    rivers: River[];
    provinceDefinitionsFile: string;
}

export interface ProvinceGraph extends Region {
    color: number;
    coverZones: Zone[];
    edges: ProvinceEdgeGraph[];
}

export interface ProvinceDefinition {
    id: number;
    localisedName: string | undefined;
    color: number;
    type: string;
    coastal: boolean;
    terrain: string;
    continent: number;
    lineNumber?: number;
}

export type Province = Omit<ProvinceGraph & ProvinceDefinition, 'edges'> & {
    edges: ProvinceEdge[];
};

export interface ProvinceEdgeGraph {
    toColor: number;
    path: Point[][];
}

export interface ProvinceEdgeAdjacency {
    from: number;
    to: number;
    through?: number;
    type: 'impassable' | string;
    start?: Point;
    stop?: Point;
    rule?: string;
    row: string[];
}

export type ProvinceEdge = Omit<ProvinceEdgeGraph & ProvinceEdgeAdjacency, 'from' | 'row' | 'toColor'>;

export interface Bookmark {
    name: string;
    date: BookmarkDate;
}

export interface BookmarkDate {
    year: number;
    month: number;
    day: number;
    hour: number;
}

export interface State extends Region, TokenInFile {
    id: number;
    name: string;
    localisedName: string | undefined;
    manpower: number;
    category: string;
    categoryColor: number;
    owner: WithCondition<string>[];
    controller: WithCondition<string>[];
    provinces: number[];
    provinceTokens?: Record<number, Token>;
    cores: WithCondition<string>[];
    claimBy: WithCondition<string>[];
    impassable: boolean;
    demilitarized: boolean | undefined;
    localSupplies: number;
    buildingsMaxLevelFactor: number;
    buildings: Record<string, number | undefined>;
    provinceBuildings: Record<number, Record<string, number | undefined> | undefined>;
    victoryPoints: Record<number, number | undefined>;
    resources: Record<string, number | undefined>;
    datedHistory: StateDatedHistory[];
}

export interface StateDatedHistory {
    date: string;
    owner: string | undefined;
    controller: string | undefined;
    cores: string[];
    demilitarized: boolean | undefined;
    buildings: Record<string, number | undefined>;
    provinceBuildings: Record<number, Record<string, number | undefined> | undefined>;
}

export interface WithCondition<T> {
    condition: ConditionComplexExpr;
    value: T;
}

export interface Railway {
    provinces: number[];
    level: number;
}

export interface SupplyNode {
    province: number;
    level: number;
}

export interface WorldMapWarning extends Warning<WorldMapWarningSource[]> {
    relatedFiles: string[];
}

export type WorldMapWarningSource = WarningSourceProvince | WarningSourceIdOnly | WarningSourceName | WarningRiver;

interface WarningSourceBase {
    type: string;
}

interface WarningSourceProvince extends WarningSourceBase {
    type: 'province';
    id: number | null;
    color: number;
}

interface WarningSourceIdOnly extends WarningSourceBase {
    type: 'state' | 'strategicregion' | 'supplyarea' | 'railway' | 'supplynode';
    id: number;
}

interface WarningSourceName extends WarningSourceBase {
    type: 'statecategory';
    name: string;
}

interface WarningRiver extends WarningSourceBase {
    type: 'river';
    name: string;
    index: number;
}

export interface Country {
    tag: string;
    color: number;
    localisedName: string | undefined;
    file: string;
}

export interface MapFontGlyph {
    x: number;
    y: number;
    w: number;
    h: number;
    xOffset: number;
    yOffset: number;
    xAdvance: number;
}

export interface MapFont {
    lineHeight: number;
    imageUri: string;
    glyphs: Record<number, MapFontGlyph | undefined>;
}

export interface CountryNameHistory {
    tag: string;
    rulingParty: WithCondition<string>[];
    cosmeticTag: WithCondition<string>[];
    autonomies: WithCondition<{ target: string; autonomousState: string }>[];
}

export interface CountryLabelsData {
    histories: CountryNameHistory[];
    localisations: Record<string, string>;
    conditionExprs: ConditionItem[];
    mapFont: MapFont | undefined;
}

export interface Terrain {
    name: string;
    color: number;
    isNaval: boolean;
    file: string;
}

export interface Resource {
    name: string;
    iconFrame: number;
    imageUri: string;
    file: string;
}

export interface StrategicRegion extends Region, TokenInFile {
    id: number;
    name: string;
    localisedName: string | undefined;
    provinces: number[];
    navalTerrain: string | null;
    staticModifiers: Record<string, number | undefined>;
    weatherPeriods: StrategicRegionWeatherPeriod[];
}

export interface StrategicRegionWeatherPeriod {
    between: [number, number] | undefined;
    temperature: [number, number] | undefined;
    values: Record<string, number | [number, number] | undefined>;
}

export interface SupplyArea extends Region, TokenInFile {
    id: number;
    name: string;
    localisedName: string | undefined;
    value: number;
    states: number[];
}

export interface StateCategory {
    name: string;
    color: number;
    file: string;
}

export interface RiverBmp {
    width: number;
    height: number;
    rivers: River[];
}

export interface River {
    colors: Record<number, number>;
    ends: number[];
    boundingBox: Zone;
}

export interface Point {
    x: number;
    y: number;
}

export interface Zone {
    x: number;
    y: number;
    w: number;
    h: number;
}

export interface Region {
    boundingBox: Zone;
    centerOfMass: Point;
    mass: number;
}

export interface TokenInFile {
    file: string;
    token: Token | null;
}

export type WorldMapMessage = { command: 'savepreferences'; preferences: import('./preferences').WorldMapPreferences } | LoadedMessage | MapReadyMessage | RequestMapItemMessage | MapItemMessage | MapUpdateCompleteMessage | ErrorMessage |
    ProgressMessage | ProvinceMapSummaryMessage | OpenFileMessage | ExportMapMessage | MoveProvinceMessage | AddMapItemMessage | SelectMapItemMessage |
    RequestCountryLabelsMessage | CountryLabelsMessage;

export interface RequestCountryLabelsMessage {
    command: 'requestcountrylabels';
    loadGeneration: number;
    requestId: number;
}

export interface CountryLabelsMessage {
    command: 'countrylabels';
    loadGeneration: number;
    requestId: number;
    data: CountryLabelsData | undefined;
}

export interface LoadedMessage {
    command: 'loaded';
    force: boolean;
}

export interface MapReadyMessage {
    command: 'mapready';
    loadGeneration: number;
}

export interface RequestMapItemMessage {
    command: 'requestprovinces' | 'requeststates' | 'requestcountries' | 'requeststrategicregions' | 'requestsupplyareas' | 'requestrailways' | 'requestsupplynodes';
    start: number;
    end: number;
    loadGeneration?: number;
}

export interface MapItemMessage {
    command: 'provinces' | 'states' | 'countries' | 'warnings' | 'continents' | 'terrains' | 'strategicregions' | 'supplyareas' | 'railways' | 'supplynodes' | 'resources' | 'rivers' | 'conditionexprs' | 'bookmarks';
    data: unknown[] | string;
    start: number;
    end: number;
    loadGeneration?: number;
    count?: number;
    badCount?: number;
}

export interface MapUpdateCompleteMessage {
    command: 'mapupdatecomplete';
    loadGeneration?: number;
}

export interface ErrorMessage {
    command: 'error';
    data: string;
    loadGeneration?: number;
}

export interface ProgressMessage {
    command: 'progress';
    data: string;
    loadGeneration?: number;
}

export interface ProvinceMapSummaryMessage {
    command: 'provincemapsummary';
    data: WorldMapData;
    loadGeneration?: number;
}

export interface OpenFileMessage {
    command: 'openfile';
    type: 'state' | 'country' | 'provincedefinition' | 'strategicregion' | 'supplyarea';
    file: string;
    start: number | undefined;
    end: number | undefined;
    lineNumber?: number;
}

export interface ExportMapMessage {
    command: 'exportmap' | 'requestexportmap';
    dataUrl?: string;
    scale?: number;
}

export interface MoveProvinceMessage {
    command: 'moveprovince';
    items: MoveProvinceItem[];
}

export interface MoveProvinceItem {
    type: 'state' | 'strategicregion';
    provinces: number[];
    to: number;
    from: number | undefined;
    toFile: string;
    fromFile: string | undefined;
}

export interface AddMapItemMessage {
    command: 'addmapitem';
    type: 'state' | 'strategicregion';
}

export interface SelectMapItemMessage {
    command: 'selectmapitem';
    type: 'state' | 'strategicregion';
    id: number;
    enterEditMode: boolean;
}

export type ProgressReporter = (progress: string) => Promise<void>;

export type MapLoaderExtra = {
    warnings: WorldMapWarning[];
    conditionExprs?: ConditionItem[];
};
