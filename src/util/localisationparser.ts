import * as yaml from 'js-yaml';
import { YAMLException } from 'js-yaml';

export type ParsedLocalisationData = Record<string, Record<string, string>>;

/** Localisation keys are data, including the legacy Object.prototype setter name. */
export function setTranslation(target: Record<string, string>, key: string, value: string): void {
    if (key === '__proto__') {
        Object.defineProperty(target, key, { value, writable: true, enumerable: true, configurable: true });
    } else {
        target[key] = value;
    }
}

export function parseLocalisationFileContent(fileContent: string): ParsedLocalisationData {
    return parseLocalisationFile(preprocessYamlContent(fileContent));
}

const languageHeader = /^(l_[A-Za-z_]+)\s*:\s*(?:#.*)?$/;
const quotedEntry = /^([^:]+):\s*(?:\d+\s*)?("(?:[^"\\]|\\.)*")\s*(?:#.*)?$/;

export function preprocessYamlContent(fileContent: string): string {
    const lines: string[] = [];
    for (const raw of fileContent.split(/\r?\n/)) {
        const line = raw.trimStart();
        if (!line || line.startsWith('#')) { continue; }
        if (!lines.length || languageHeader.test(line)) {
            lines.push(line);
            continue;
        }

        // The version belongs to the key. Colons, digits and escapes inside the value are literal.
        const entry = quotedEntry.exec(line);
        if (entry) {
            lines.push(' ' + entry[1].trimEnd() + ': ' + entry[2]);
        } else {
            // Preserve malformed prose for the tolerant line parser below.
            lines.push(' ' + line.replace(/^([^:]+:)\d+(?=[^"]*")/, '$1'));
        }
    }
    return lines.join('\n');
}

export function parseLocalisationFile(fileContent: string): ParsedLocalisationData {
    try {
        return parseYamlLocalisationFile(fileContent);
    } catch (e) {
        if (!(e instanceof YAMLException)) {
            throw e;
        }

        const recovered = parseLocalisationLines(fileContent);
        if (Object.values(recovered).some(entries => Object.keys(entries).length > 0)) {
            return recovered;
        }

        throw e;
    }
}

function parseYamlLocalisationFile(fileContent: string): ParsedLocalisationData {
    const result: ParsedLocalisationData = {};
    const parsed = yaml.load(fileContent, { schema: yaml.JSON_SCHEMA, json: true }) as Record<string, unknown>;

    for (const langKey in parsed) {
        if (!langKey.startsWith('l_')) {
            continue;
        }

        const entries = parsed[langKey];
        if (!entries || typeof entries !== 'object' || Array.isArray(entries)) {
            continue;
        }

        result[langKey] = result[langKey] || {};
        for (const key in entries) {
            const value = (entries as Record<string, unknown>)[key];
            if (typeof value === 'string') {
                setTranslation(result[langKey], key, value);
            }
        }
    }

    return result;
}

function parseLocalisationLines(fileContent: string): ParsedLocalisationData {
    const result: ParsedLocalisationData = {};
    let currentLanguage: string | undefined;

    for (const line of fileContent.split(/\r?\n/)) {
        const header = languageHeader.exec(line.trimStart());
        if (header) {
            currentLanguage = header[1];
            result[currentLanguage] = result[currentLanguage] || {};
            continue;
        }

        if (!currentLanguage || /^\s*#/.test(line)) {
            continue;
        }

        // Paradox localisation is line-oriented. Capture from the first opening
        // quote to the final quote so unescaped quotes in mod prose do not make
        // every otherwise valid entry in the file disappear from the index.
        const entry = /^\s*([^:#][^:]*?)\s*:\s*\d*\s*"(.*)"\s*(?:#.*)?$/.exec(line);
        if (!entry) {
            continue;
        }

        setTranslation(result[currentLanguage], entry[1].trim(), decodeLocalisationValue(entry[2]));
    }

    return result;
}

function decodeLocalisationValue(value: string): string {
    return value.replace(/\\([\\"nrt])/g, (_match, escape: string) => {
        switch (escape) {
            case '\\': return '\\';
            case '"': return '"';
            case 'n': return '\n';
            case 'r': return '\r';
            case 't': return '\t';
            default: return `\\${escape}`;
        }
    });
}
