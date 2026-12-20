import { promises as dns } from "node:dns";

const domain = process.argv[2];
const dmarc = await dns.resolveTxt(`_dmarc.${domain}`);
console.log(dmarc.map((parts) => parts.join("")));
