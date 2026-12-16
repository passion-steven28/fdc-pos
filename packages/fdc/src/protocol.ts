import XMLBuilder from "fast-xml-builder";
import { XMLParser, XMLValidator } from "fast-xml-parser";
export type XmlNode = Record<string, unknown>;
const parser = new XMLParser({
	ignoreAttributes: false,
	parseTagValue: false,
	ignoreDeclaration: true,
});
const builder = new XMLBuilder({ ignoreAttributes: false });
export function decode(xml: string): XmlNode {
	if (/<!DOCTYPE|<!ENTITY|\0/i.test(xml) || XMLValidator.validate(xml) !== true)
		throw new Error("Invalid FDC XML");
	const root = parser.parse(xml);
	if (Object.keys(root).length !== 1 || Array.isArray(Object.values(root)[0]))
		throw new Error("Invalid XML root");
	return root;
}
export function encode(node: XmlNode): string {
	return builder.build(node);
}
