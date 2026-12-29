import type { ChatCompletionTool } from '../types/models';

export const MAX_TOOL_CALL_DEPTH = 30;
export const MAX_TOOL_CALLS_PER_TURN = 100;
export const MAX_IDENTICAL_TOOL_CALLS = 3;
export const MAX_CONSECUTIVE_TOOL_FAILURES = 3;
export const NEW_TOPIC_MARKER = '开始新话题';
export const PERFORMANCE_GUIDANCE_PENDING_MARKER = '下一条消息将注入演出指导';
export const PERFORMANCE_GUIDANCE_TOOL_NAME = 'performance_guidance';
export const LOAD_SKILL_TOOL_NAME = 'load_skill';
export const INSTALL_SKILL_TOOL_NAME = 'install_skill';
export const UNINSTALL_SKILL_TOOL_NAME = 'uninstall_skill';

export const PERFORMANCE_GUIDANCE_TOOL: ChatCompletionTool = {
  type: 'function',
  function: {
    name: PERFORMANCE_GUIDANCE_TOOL_NAME,
    description: 'Get performance guidance for the current response. Do not call this tool autonomously.',
    parameters: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
};

export const LOAD_SKILL_TOOL: ChatCompletionTool = {
  type: 'function',
  function: {
    name: LOAD_SKILL_TOOL_NAME,
    description: 'Load one installed and enabled Skill that is relevant to the current task. This only reads static Skill instructions.',
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string', minLength: 1, maxLength: 255, description: 'Qualified Skill name, or an unambiguous installed short name explicitly referenced by the user.' },
      },
      required: ['name'],
      additionalProperties: false,
    },
  },
};

export const INSTALL_SKILL_TOOL: ChatCompletionTool = {
  type: 'function',
  function: {
    name: INSTALL_SKILL_TOOL_NAME,
    description: 'Install one Skill from a public GitHub source for the current user (global, -g) using the standard skills CLI.',
    parameters: {
      type: 'object',
      properties: {
        source: { type: 'string', minLength: 3, maxLength: 2048, description: 'Public GitHub source: owner/repo, owner/repo@skill, owner/repo/subpath, or a github.com HTTPS URL.' },
        skill: { type: 'string', minLength: 1, maxLength: 128, description: 'Optional exact Skill name when the repository contains multiple Skills.' },
      },
      required: ['source'],
      additionalProperties: false,
    },
  },
};

export const UNINSTALL_SKILL_TOOL: ChatCompletionTool = {
  type: 'function',
  function: {
    name: UNINSTALL_SKILL_TOOL_NAME,
    description: 'Uninstall one installed Skill for the current user, removing its files and records.',
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string', minLength: 1, maxLength: 255, description: 'Qualified Skill name, or an unambiguous installed short name.' },
      },
      required: ['name'],
      additionalProperties: false,
    },
  },
};

export const SKILL_MANAGEMENT_TOOL_NAMES = [LOAD_SKILL_TOOL_NAME, INSTALL_SKILL_TOOL_NAME, UNINSTALL_SKILL_TOOL_NAME] as const;

export const BUILTIN_TOOL_NAMES = [
  ...SKILL_MANAGEMENT_TOOL_NAMES,
  'run_shell_script',
  'roll_dice',
  'file_read',
  'file_write',
  'file_edit',
  'file_display',
  'generate_image',
  'create_tool',
  'update_tool',
  'delete_tool',
  'get_tavern_info',
  'get_character_info',
  'get_lorebook_info',
  'get_tool_info',
  'create_character',
  'update_character',
  'delete_character',
  'create_conversation',
  'create_lorebook',
  'update_lorebook',
  'delete_lorebook',
] as const;

const fn = (name: string, description: string, parameters: Record<string, unknown>): ChatCompletionTool => ({
  type: 'function',
  function: { name, description, parameters },
});

export const BUILTIN_TOOLS: ChatCompletionTool[] = [
  LOAD_SKILL_TOOL,
  INSTALL_SKILL_TOOL,
  UNINSTALL_SKILL_TOOL,
  fn(
    'run_shell_script',
    'Execute local commands to process files, run code, or perform system operations.',
    {
      type: 'object',
      properties: {
        script: {
          type: 'string',
          maxLength: 8000,
          description: 'Local command script (max 20 commands) executed in the current session workspace. $WORKSPACE is the persistent workspace root, $TMPDIR is a writable temporary directory for this execution, and $SKILLS_DIR contains mounted read-only Skills. Absolute paths starting with one of these variables, or workspace-relative paths that remain within the allowed roots, are accepted. Unsupported: parameter expansion other than these documented variables, variable assignments, command substitution, glob expansion, heredocs, background execution, arbitrary file-descriptor operations, and interactive commands.',
        },
      },
      required: ['script'],
      additionalProperties: false,
    }
  ),
  fn(
    'roll_dice',
    'Roll dice for tabletop RPG. Supports expressions like d20, 2d6, 3d10+2. Natural 20 / natural 1 on a single d20 are reported as critical success/failure.',
    {
      type: 'object',
      properties: {
        expression: {
          type: 'string',
          description: "Dice expression, e.g. 'd20', '2d6', '3d10+2'",
        },
      },
      required: ['expression'],
      additionalProperties: false,
    }
  ),
  fn(
    'file_read',
    'Read a file from the current conversation workspace. Text files return their text; PNG, JPEG, WebP, and GIF images return the image so you can inspect it visually. Other binary files are rejected with an explanation.',
    {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          description: 'Relative path inside the current conversation workspace. Absolute paths and parent traversal are rejected. The file must exist.',
        },
      },
      required: ['path'],
      additionalProperties: false,
    }
  ),
  fn(
    'file_write',
    'Create, overwrite, or append to a file in the current conversation workspace.',
    {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          description: 'Relative path inside the current conversation workspace. Absolute paths and parent traversal are rejected.',
        },
        content: {
          type: 'string',
          description: 'File content as a string.',
        },
        append: {
          type: 'boolean',
          description: 'Append to existing file instead of overwriting.',
        },
      },
      required: ['path', 'content'],
      additionalProperties: false,
    }
  ),
  fn(
    'file_edit',
    'Replace exact text in an existing file. Prefer this over file_write for small code changes.',
    {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          description: 'Relative path inside the current conversation workspace. Absolute paths and parent traversal are rejected. The file must exist.',
        },
        old_text: {
          type: 'string',
          minLength: 1,
          description: 'Exact text to replace, including whitespace and indentation.',
        },
        new_text: {
          type: 'string',
          description: 'Replacement text. Use an empty string to delete old_text.',
        },
        expected_replacements: {
          type: 'integer',
          minimum: 1,
          maximum: 100,
          default: 1,
          description: 'Required number of exact matches. Defaults to 1.',
        },
      },
      required: ['path', 'old_text', 'new_text'],
      additionalProperties: false,
    }
  ),
  fn(
    'file_display',
    'Display any file from the current workspace to the user in a popup. Useful for inspecting existing files, reviewing generated output (reports, dashboards, images, HTML pages), browsing workspace content, or granting an existing HTML popup a new one-time message submission permission. Only shows the file in the UI — it does NOT return the file content; use file_read to actually read the content.',
    {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          description: 'Relative path inside the current workspace. Must exist.',
        },
        title: {
          type: 'string',
          description: 'Optional popup title. Defaults to the file name.',
        },
        allowMessageSubmission: {
          type: 'boolean',
          default: false,
          description: 'Grant the displayed HTML popup a one-time permission to submit one user message to the bound conversation. Defaults to false and has no effect for non-HTML files.',
        },
        postSubmitBehavior: {
          type: 'string',
          enum: ['keep-open', 'close'],
          default: 'keep-open',
          description: 'What the HTML popup does after its user message is accepted. Only applies when allowMessageSubmission is true.',
        },
      },
      required: ['path'],
      additionalProperties: false,
    }
  ),
  fn(
    'generate_image',
    'Generate an image from a text prompt with the configured image service.',
    {
      type: 'object',
      properties: {
        prompt: { type: 'string', minLength: 1, maxLength: 10000, description: 'Detailed image description.' },
        filename: {
          type: 'string',
          maxLength: 64,
          description: 'Optional readable file name without a directory. Keep it short and descriptive; the extension and a uniqueness suffix are added automatically.',
        },
        size: { type: 'string', pattern: '^\\d{2,5}\\*\\d{2,5}$', default: '1024*1024', description: 'Image size, for example 1024*1024.' },
      },
      required: ['prompt'],
      additionalProperties: false,
    }
  ),
  fn(
    'create_tool',
    'Create a tool that provides one callable tool to characters. Define its tool schema and declarative execution. The new tool is not enabled for any character until update_character enables it.',
    {
      type: 'object',
      properties: {
        name: {
          type: 'string',
          pattern: '^[a-z][a-z0-9_]*$',
          minLength: 3,
          maxLength: 40,
          description: 'Lowercase snake_case tool name, 3-40 chars',
        },
        description: { type: 'string', maxLength: 500 },
        parameters: {
          type: 'object',
          description: 'JSON Schema parameter object (must be type: object with properties)',
        },
        execution: {
          type: 'object',
          description: getExecutionDescription(),
          additionalProperties: false,
          required: ['type'],
          properties: executionProperties(),
        },
      },
      required: ['name', 'description', 'parameters', 'execution'],
      additionalProperties: false,
    }
  ),
  fn(
    'update_tool',
    'Update an existing tool and its provided tool definition (name, description, parameters, or execution). Requires user confirmation. Built-in tools are protected.',
    {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Existing tool name' },
        new_name: { type: 'string', pattern: '^[a-z][a-z0-9_]*$', minLength: 3, maxLength: 40 },
        description: { type: 'string', maxLength: 500 },
        parameters: { type: 'object' },
        execution: {
          type: 'object',
          additionalProperties: false,
          required: ['type'],
          properties: executionProperties(),
        },
      },
      required: ['name'],
      additionalProperties: false,
    }
  ),
  fn(
    'delete_tool',
    'Delete a tool. Requires user confirmation. Built-in tools cannot be deleted.',
    {
      type: 'object',
      properties: { name: { type: 'string' } },
      required: ['name'],
      additionalProperties: false,
    }
  ),
  fn(
    'get_tavern_info',
    'Read a read-only tavern overview: characters, Lorebooks, tool summaries, and career statistics.',
    {
      type: 'object',
      properties: {
        fields: {
          type: 'array',
          items: { type: 'string', enum: ['characters', 'lorebooks', 'tools', 'career_stats'] },
          minItems: 1,
          uniqueItems: true,
          description: 'Fields to include',
        },
      },
      required: ['fields'],
      additionalProperties: false,
    }
  ),
  fn(
    'get_character_info',
    'Get the details of a character card by name.',
    {
      type: 'object',
      properties: { name: { type: 'string', description: 'Existing character name' } },
      required: ['name'],
      additionalProperties: false,
    }
  ),
  fn(
    'get_lorebook_info',
    'Get the details of a Lorebook by name.',
    {
      type: 'object',
      properties: { name: { type: 'string', description: 'Existing Lorebook name' } },
      required: ['name'],
      additionalProperties: false,
    }
  ),
  fn(
    'get_tool_info',
    'Get a tool and its provided tool definition, including parameters and execution configuration.',
    {
      type: 'object',
      properties: { name: { type: 'string', description: 'Existing tool name' } },
      required: ['name'],
      additionalProperties: false,
    }
  ),
  fn(
    'create_character',
    'Create a new character (NPC) in the tavern. The character becomes available for NPC or group sessions.',
    {
      type: 'object',
      properties: {
        name: { type: 'string', minLength: 1, maxLength: 40 },
        greeting: { type: 'string', minLength: 1, maxLength: 1000, description: 'First message the character says' },
        alternate_greetings: { type: 'array', items: { type: 'string', maxLength: 1000 }, description: 'Optional alternative greetings; one is picked at random when a chat starts' },
        prompt: { type: 'string', minLength: 1, maxLength: 4000, description: 'Persona / system prompt' },
        avatar_path: { type: 'string', description: 'Optional image path relative to the current workspace (PNG, JPEG, WebP, BMP, or AVIF)' },
      },
      required: ['name', 'greeting', 'prompt'],
      additionalProperties: false,
    }
  ),
  fn(
    'update_character',
    'Update an existing character. Requires user confirmation. Built-in characters only allow tool assignment changes.',
    {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Existing character name' },
        new_name: { type: 'string', maxLength: 40 },
        greeting: { type: 'string', maxLength: 1000 },
        alternate_greetings: { type: 'array', items: { type: 'string', maxLength: 1000 }, description: 'Replace the full list of alternate greetings' },
        prompt: { type: 'string', maxLength: 4000 },
        avatar_path: { anyOf: [{ type: 'string' }, { type: 'null' }], description: 'Image path relative to the current workspace; use null to clear the avatar (PNG, JPEG, WebP, BMP, or AVIF)' },
        enable_tools: { type: 'array', items: { type: 'string' }, description: 'Tool names to enable (must exist)' },
        disable_tools: { type: 'array', items: { type: 'string' }, description: 'Tool names to disable' },
      },
      required: ['name'],
      additionalProperties: false,
    }
  ),
  fn(
    'delete_character',
    'Delete a character. Requires user confirmation. Built-in characters are protected and cannot be deleted.',
    {
      type: 'object',
      properties: { name: { type: 'string' } },
      required: ['name'],
      additionalProperties: false,
    }
  ),
  fn(
    'create_conversation',
    'Create a new conversation. The player is always included automatically; you only need to specify the characters to add, plus optional Lorebook, speaking order, random-order switch, mention-only mode, and user persona.',
    {
      type: 'object',
      properties: {
        title: { type: 'string', maxLength: 60, description: 'Conversation name' },
        participants: {
          type: 'array',
          items: { type: 'string' },
          minItems: 1,
          maxItems: 5,
          uniqueItems: true,
          description: 'Character names to add to the conversation. The player is included automatically.',
        },
        world_book: { type: 'string', description: 'Optional Lorebook name' },
        speaking_order: {
          type: 'array',
          items: { type: 'string' },
          uniqueItems: true,
          description: "Optional fixed speaking order. Use character names plus 'user' for the player.",
        },
        user_persona: { type: 'string', description: 'Optional character name used as the user persona' },
        random_order: { type: 'boolean', default: false, description: 'Whether to randomize speaking order each round' },
        mention_only_mode: { type: 'boolean', default: false, description: 'In group chats, require characters to pass speaking control by @mentioning another character. Useful for reasoning games and other scenarios that require strict turn control.' },
        enable_greeting: {
          type: 'boolean',
          default: true,
          description: 'Whether to seed an opening greeting. In group chats, only the first non-user speaker greets; if the user goes first, no greeting is added.',
        },
      },
      required: ['participants'],
      additionalProperties: false,
    }
  ),
  fn(
    'create_lorebook',
    'Create a Lorebook (world-building text appended to character personas).',
    {
      type: 'object',
      properties: {
        name: { type: 'string', minLength: 1, maxLength: 60 },
        content: { type: 'string', minLength: 1, maxLength: 10000, description: 'World-building plain text' },
      },
      required: ['name', 'content'],
      additionalProperties: false,
    }
  ),
  fn(
    'update_lorebook',
    'Update a Lorebook. Requires user confirmation.',
    {
      type: 'object',
      properties: {
        name: { type: 'string' },
        new_name: { type: 'string', maxLength: 60 },
        content: { type: 'string', maxLength: 10000 },
      },
      required: ['name'],
      additionalProperties: false,
    }
  ),
  fn(
    'delete_lorebook',
    'Delete a Lorebook. Requires user confirmation. Unlinks from all sessions.',
    {
      type: 'object',
      properties: { name: { type: 'string' } },
      required: ['name'],
      additionalProperties: false,
    }
  ),
];

function executionProperties(): Record<string, unknown> {
  return {
    type: { type: 'string', enum: ['template', 'http_get', 'javascript', 'shell'] },
    template: { type: 'string', description: 'template type: result template with {{param}} placeholders' },
    url: { type: 'string', description: "http_get type: public https URL with {{param}} placeholders" },
    code: { type: 'string', maxLength: 100000, description: "javascript type: JS code. Reads 'input' (args object), assigns JSON-safe 'result'. Supports async/await. Injected helpers: await $read(path)->string, $write(path, content), $append(path, content), $list()->[paths], and $display(path, { title?, allowMessageSubmission?, postSubmitBehavior? }) to open a workspace file in a popup. allowMessageSubmission defaults to false and explicitly grants an HTML popup a one-time permission to submit one user message. postSubmitBehavior is 'keep-open' or 'close' and only applies when that permission is granted. When `allowMessageSubmission` is enabled, an HTML popup can submit one user message to its bound conversation with `const accepted = await window.tavern.submitUserMessage(text)` or `await window.tavern.submitUserMessage({ text, images: [blobOrFile] })` (text may be empty when images are supplied). Images accept Blob/File values only: up to 4 PNG, JPEG, or WebP images, 5 MB each and 10 MB total, at most 8192 px per side and 25 megapixels. If `accepted` is `true`, the whole message has been persisted and that popup’s one-time submission permission has been consumed; otherwise nothing was sent. Further submissions require a new display opened with `allowMessageSubmission: true`. Helper paths must be relative to the current session workspace; absolute paths and parent traversal (..) are rejected. Only one file may be displayed per execution." },
    script: { type: 'string', maxLength: 8000, description: 'shell: local command script (max 20 commands) executed in the current session workspace. $WORKSPACE is the persistent workspace root and $TMPDIR is a writable temporary directory for this execution. Absolute paths starting with one of these variables, or workspace-relative paths that remain within the allowed roots, are accepted. Unsupported: parameter expansion other than these documented variables, variable assignments, command substitution, glob expansion, heredocs, background execution, arbitrary file-descriptor operations, and interactive commands.' },
  };
}

function getExecutionDescription(): string {
  return [
    'Declarative implementation of the tool provided by this plugin. One of:',
    '- template: `{template: "As of {{date}}, the price is {{price}}"}`, placeholders interpolated from args',
    '- http_get: `{url: "https://public.example.com/api?q={{q}}"}`, public HTTPS hostname required',
    '- javascript: `{code: "await $display(\'dashboard.html\', { title: \'Dashboard\', allowMessageSubmission: true, postSubmitBehavior: \'keep-open\' }); result = { ok: true };"}`, reads `input`, assigns JSON-safe `result`; supports async/await and can access the workspace through `await $read/$write/$append/$list/$display`. `$display` opens one existing text, image, or HTML file in a popup. `allowMessageSubmission: true` explicitly grants the HTML popup a one-time permission to submit one user message; only then does `postSubmitBehavior` (`keep-open` or `close`) apply. When `allowMessageSubmission` is enabled, an HTML popup can submit one user message to its bound conversation with `const accepted = await window.tavern.submitUserMessage(text)` or `await window.tavern.submitUserMessage({ text, images: [blobOrFile] })` (text may be empty when images are supplied). Images accept Blob/File values only: up to 4 PNG, JPEG, or WebP images, 5 MB each and 10 MB total, at most 8192 px per side and 25 megapixels. If `accepted` is `true`, the whole message has been persisted and that popup’s one-time submission permission has been consumed; otherwise nothing was sent. Further submissions require a new display opened with `allowMessageSubmission: true`. Helpers only accept relative paths in the current session workspace; absolute paths and `..` are rejected',
    '- shell: `{script: "cat input.txt > $TMPDIR/output.txt"}` — execute a local command script in the current session workspace (max 20 commands). `$WORKSPACE` is the persistent workspace root and `$TMPDIR` is writable temporary storage for this execution. Absolute paths starting with one of these variables, or workspace-relative paths that remain within the allowed roots, are accepted. Unsupported: parameter expansion other than these documented variables, variable assignments, command substitution, glob expansion, heredocs, background execution, arbitrary file-descriptor operations, and interactive commands.',
  ].join(' ');
}

/** 默认内置工具名列表（酒馆老板默认启用全部持久化内置工具）。 */
export const ALL_BUILTIN_TOOL_NAMES = [...BUILTIN_TOOL_NAMES];
