const MAX_PAYLOAD = 1024 * 1024;
const HEADER = 6;
function checkSize(size: number) {
	if (size === 0 || size > MAX_PAYLOAD) throw new Error("Invalid frame size");
}
export function frame(xml: string) {
	const size = Buffer.byteLength(xml);
	checkSize(size);
	const bytes = Buffer.alloc(HEADER + size);
	bytes.writeUInt32BE(size);
	bytes.write(xml, HEADER);
	return bytes;
}

export class Frames {
	private buffer = Buffer.alloc(HEADER);
	private offset = 0;
	private readonly decoder = new TextDecoder("utf-8", { fatal: true });
	push(chunk: Buffer) {
		let data = chunk;
		const messages: string[] = [];
		while (data.length) {
			const n = data.copy(this.buffer, this.offset);
			this.offset += n;
			data = data.subarray(n);
			if (this.offset !== this.buffer.length) break;
			if (this.buffer.length === HEADER) {
				const size = this.buffer.readUInt32BE();
				checkSize(size);
				if (this.buffer.readUInt16BE(4) !== 0)
					throw new Error("Unsupported FDC algorithm");
				this.buffer = Buffer.alloc(HEADER + size);
			} else {
				messages.push(this.decoder.decode(this.buffer.subarray(HEADER)));
				this.buffer = Buffer.alloc(HEADER);
				this.offset = 0;
			}
		}
		return messages;
	}
}
