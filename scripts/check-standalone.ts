// CI checks tracked paths and contents only. Report filenames without printing configuration values.
import { execFileSync } from "node:child_process";
import { lstatSync, readFileSync, readlinkSync } from "node:fs";

const retiredFiles = /^(?:hosting\.json|\.vault\.ya?ml|\.github\/workflows\/(?:retire|deploy)\.ya?ml|tools\/auth[-_]relay\/.*|scripts\/check-vault\.ts|src\/server\/vault-keys\.ts)$/i;
const retiredReferences = [
  /crvouga(?:-organization)?\/personal\b|\bpersonal\s+infra-|\bchrisvouga\.dev\b/i,
  /\b(?:hosting\.json|retire_services|railway\.internal)\b/i,
  /\b(?:auth[-_ ]relay|relay:register|relay:fingerprint|OIDC_IDP_HINT)/i,
  /\b(?:vault(?:\b|_)|openbao(?:\b|_)|secret\/(?:data\/)?(?:apps|platform|personal)\/)/i,
];

const files = execFileSync("git", ["ls-files", "-z"], { encoding: "utf8" }).split("\0");
for (const file of files) {
  if (!file || file === "scripts/check-standalone.ts") continue;
  const stat = lstatSync(file);
  const source = stat.isSymbolicLink() ? readlinkSync(file) : stat.isFile() ? readFileSync(file, "utf8") : "";
  if (retiredFiles.test(file) || retiredReferences.some((pattern) => pattern.test(source))) {
    console.error(`${file}: remove the retired hosting or shared platform dependency`);
    process.exitCode = 1;
  }
}
