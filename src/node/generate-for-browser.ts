import fs from "node:fs/promises";
import path from "node:path";
import { type Mock } from "../main";
import { extractFileContent } from "./extract-file-content";

/**
 * @beta
 */
export interface GenerateForBrowserOptions {
    /**
     * Path to start search for files
     *
     * defaults to process.cwd()
     */
    rootPath?: string;
    /**
     * If you want to add a prefix to your api calls
     *
     */
    baseApiPath?: string;
}

/**
 * @internal
 */
interface NormalizedBrowserOptions {
    rootPath: string;
    baseApiPath: string;
}

interface BrowserMockFile {
    path: string;
    type: "json" | "module";
    meta: {
        url: string;
        method: string;
    };
}

const defaultOptions: NormalizedBrowserOptions = {
    rootPath: process.cwd(),
    baseApiPath: "",
};

async function findApiFiles(
    apiDirectory: string,
    rootPath: string,
): Promise<string[]> {
    return await Array.fromAsync(
        fs.glob([`${apiDirectory}/**/*.{js,json,cjs,mjs}`], {
            cwd: rootPath,
        }),
        (it) => it.replaceAll("\\", "/"),
    );
}

function getMockMetadata(
    file: string,
    apiDirectory: string,
    baseApiPath: string,
): BrowserMockFile["meta"] {
    let apiPath = file.replace(apiDirectory, "");
    const fileParts = path.parse(apiPath);

    apiPath = path.posix.join(fileParts.dir, fileParts.name);

    const findMethod = /_(?<method>.*)/.exec(fileParts.name);
    let methodType = "GET";
    if (findMethod) {
        methodType = findMethod.groups?.method.toLocaleUpperCase() ?? "GET";

        if (methodType !== "GET") {
            apiPath = apiPath.replace(`_${methodType.toLocaleLowerCase()}`, "");
        }
    }

    return {
        url: `${baseApiPath}${apiPath}`,
        method: methodType,
    };
}

/**
 * Create a list of responses from your file system to be used in a browser environment
 * @beta
 */
export async function generateForBrowser(
    apiDirectory: string,
    userOptions: GenerateForBrowserOptions = defaultOptions,
): Promise<Mock[]> {
    const options: NormalizedBrowserOptions = {
        ...defaultOptions,
        ...userOptions,
    };
    const apiFiles = await findApiFiles(apiDirectory, options.rootPath);

    const data: Mock[] = [];
    for (const file of apiFiles) {
        const filePath = path.join(options.rootPath, file);
        const content = await extractFileContent(filePath);
        content.meta = getMockMetadata(file, apiDirectory, options.baseApiPath);
        data.push(content);
    }
    return data;
}

/** @beta */
export async function generateForBrowserModule(
    apiDirectory: string,
    outputFilePath: string,
    userOptions: GenerateForBrowserOptions = defaultOptions,
): Promise<void> {
    const options: NormalizedBrowserOptions = {
        ...defaultOptions,
        ...userOptions,
    };
    const outputPath = path.resolve(options.rootPath, outputFilePath);
    if (path.extname(outputPath) !== ".mjs") {
        throw new Error(
            `The generated browser module must use the ".mjs" extension: "${outputFilePath}"`,
        );
    }

    const apiFiles = await findApiFiles(apiDirectory, options.rootPath);
    const browserFiles = apiFiles.filter(
        (file) =>
            path.resolve(options.rootPath, file) !== outputPath &&
            path.extname(file) !== ".cjs",
    );
    const commonJsFiles = apiFiles.filter(
        (file) => path.extname(file) === ".cjs",
    );
    if (commonJsFiles.length > 0) {
        throw new Error(
            `CommonJS mock files cannot be dynamically loaded in a browser: ${commonJsFiles.join(", ")}`,
        );
    }

    const files: BrowserMockFile[] = browserFiles.map((file) => {
        const filePath = path.resolve(options.rootPath, file);
        const relativePath = path
            .relative(path.dirname(outputPath), filePath)
            .split(path.sep)
            .join("/");
        if (/[#?%]/.test(relativePath)) {
            throw new Error(
                `Mock file paths cannot contain "#", "?" or "%" when generating browser imports: "${relativePath}"`,
            );
        }

        return {
            path:
                relativePath.startsWith("./") || relativePath.startsWith("../")
                    ? relativePath
                    : `./${relativePath}`,
            type: path.extname(file) === ".json" ? "json" : "module",
            meta: getMockMetadata(file, apiDirectory, options.baseApiPath),
        };
    });

    const imports = files
        .map((file) => {
            const attributes =
                file.type === "json" ? ', { with: { type: "json" } }' : "";
            return `    { load: () => import(${JSON.stringify(file.path)}${attributes}), meta: ${JSON.stringify(file.meta)} },`;
        })
        .join("\n");

    const generatedModule = `const files = [
${imports}
];

const mocks = await Promise.all(
    files.map(async ({ load, meta }) => {
        const mockModule = await load();
        const mock =
            typeof mockModule.default === "string"
                ? JSON.parse(mockModule.default)
                : mockModule.default;
        return { ...mock, meta };
    }),
);

export default mocks;
`;

    await fs.mkdir(path.dirname(outputPath), { recursive: true });
    await fs.writeFile(outputPath, generatedModule, "utf8");
}
