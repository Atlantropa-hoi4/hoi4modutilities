import { readFileFromModOrHOI4 } from "../../../util/fileloader";
import { localize } from "../../../util/i18n";
import type { ProgressReporter, ProvinceDefinition } from "../definitions";
import { FileLoader, LoadResultOD } from "./common";
import { createLocalisedTextQuickIfReadyResolver } from "../../../util/localisationIndex";

export class DefinitionsLoader extends FileLoader<ProvinceDefinition[]> {
    protected async loadFromFile(): Promise<LoadResultOD<ProvinceDefinition[]>> {
        return {
            result: await loadDefinitions(this.file, e => this.fireOnProgressEvent(e)),
            warnings: [],
        };
    }

    public toString() {
        return `[DefinitionsLoader: ${this.file}]`;
    }
}

async function loadDefinitions(definitionsFile: string, progressReporter: ProgressReporter): Promise<ProvinceDefinition[]> {
    await progressReporter(localize('worldmap.progress.loadingprovincedef', 'Loading province definitions...'));

    const [definitionsBuffer] = await readFileFromModOrHOI4(definitionsFile);
    const resolveText = createLocalisedTextQuickIfReadyResolver();
    const definitions: ProvinceDefinition[] = [];
    const lines = definitionsBuffer.toString().split(/(?:\r\n|\n|\r)/);
    for (let lineNumber = 0; lineNumber < lines.length; lineNumber++) {
        const row = lines[lineNumber].split(/[,;]/);
        if (row.length >= 8) { definitions.push(convertRowToProvince(row, lineNumber, resolveText)); }
    }
    return definitions;
}

function convertRowToProvince(row: string[], lineNumber: number, resolveText: (key: string) => string | undefined): ProvinceDefinition {
    const id = parseInt(row[0]);
    const r = parseInt(row[1]);
    const g = parseInt(row[2]);
    const b = parseInt(row[3]);
    const type = row[4];
    const continent = parseInt(row[7]);

    return {
        id,
        localisedName: resolveText(`VICTORY_POINTS_${id}`),
        color: (r << 16) | (g << 8) | b,
        type,
        coastal: row[5].trim().toLowerCase() === 'true',
        terrain: row[6],
        continent,
        lineNumber,
    };
}
