import {appendFileSync, writeFileSync} from "node:fs";
import { styleText } from 'node:util';
const LOG_FILE = "/tmp/deploy.log";

export function log(str: string): void {
    str = str + "\n";
    // process.stderr.write(styleText("green", str));
    appendFileSync(LOG_FILE, "log :: "+str);
}
export function error(str: string): void {
    str = str + "\n";
    process.stderr.write(styleText("red", "❌ \t"+str));
    appendFileSync(LOG_FILE, "error :: "+str);
}
export function warn(str: string): void {
    str = str + "\n";
    process.stderr.write(styleText("yellow", "⚠️ \t" + str));
    appendFileSync(LOG_FILE, "warn :: "+str);
}
export function clearLog() {
    writeFileSync(LOG_FILE, "");
}
