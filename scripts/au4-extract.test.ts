import { describe, expect, test } from "bun:test";
import { parseAppMenu } from "./au4-extract/parse-appmenu";
import {
  parseBuiltinEffectSymbols,
  parseBuiltinLoader,
  parseNyquistHeader,
} from "./au4-extract/parse-effects";
import { parsePreferences } from "./au4-extract/parse-preferences";
import { parseShortcuts } from "./au4-extract/parse-shortcuts";
import { parseCommandsRegister } from "./au4-extract/parse-commands";
import {
  collectCommandConstants,
  collectTypedCommands,
} from "./au4-extract/cpp-utils";

/*
  Fixtures are excerpts of the Audacity 4.1 sources the extractor
  reads, pinning each idiom the parsers must understand. When upstream
  changes shape, these tests keep passing (they pin the parser, not the
  repo) — the live extraction's warnings are what surface the drift.
*/

describe("parseShortcuts", () => {
  const JSON_DEFAULTS = `[
    {
        "scope": "NAVIGATION",
        "shortcuts": [
            { "command": "command://navigation/next-section", "sequences": ["F6", "\`"] }
        ]
    },
    {
        "scope": "APP",
        "shortcuts": [
            { "command": "command://app/preferences", "sequences": ["Ctrl+P"] },
            { "command": "command://app/about" }
        ]
    }
]`;
  const JSON_MAC = `[
    { "scope": "APP", "shortcuts": [
        { "command": "command://app/preferences", "sequences": ["Ctrl+,"] },
        { "command": "command://app/nowhere", "sequences": ["Ctrl+N"] }
    ] }
]`;

  test("reads scopes, sequences and macOS overrides", () => {
    const { shortcuts, warnings } = parseShortcuts(JSON_DEFAULTS, JSON_MAC);
    expect(shortcuts).toEqual([
      {
        action: "command://navigation/next-section",
        sequences: ["F6", "`"],
        sourceGroup: "NAVIGATION",
      },
      {
        action: "command://app/preferences",
        sequences: ["Ctrl+P"],
        sourceGroup: "APP",
        macSequences: ["Ctrl+,"],
      },
      { action: "command://app/about", sequences: [], sourceGroup: "APP" },
    ]);
    expect(warnings).toEqual([
      "shortcuts_mac.json: command://app/nowhere has no default entry",
    ]);
  });

  test("warns on a command listed in two scopes, keeping the first", () => {
    const twice = `[
      { "scope": "A", "shortcuts": [{ "command": "x", "sequences": ["1"] }] },
      { "scope": "B", "shortcuts": [{ "command": "x", "sequences": ["2"] }] }
    ]`;
    const { shortcuts, warnings } = parseShortcuts(twice);
    expect(shortcuts).toHaveLength(1);
    expect(shortcuts[0].sourceGroup).toBe("A");
    expect(warnings).toEqual(["shortcuts.json: x appears in both A and B"]);
  });
});

describe("parseCommandsRegister", () => {
  const HEADER = `
namespace au::playback {
inline static const muse::rcommand::Command PLAYBACK_PLAY_SELECTION_COMMAND("command://playback/play-selection");
inline static const muse::rcommand::Command PLAYBACK_LOOP_COMMAND("command://playback/toggle-loop");

struct PlayFromStartCommand {
    cprop_decl id = muse::rcommand::Command("command://playback/play-from-start");
    //: Command title: shown as a menu item or a button label; keep it short
    cprop_decl title = muse::MnemonicString(muse::TranslatableString("command", "Play from start"));
    //: Command description: shown as a tooltip; can be a full sentence
    cprop_decl description = muse::TranslatableString("command_description",
                                                      "Play the project from the start");
    cprop_decl availabilities = muse::rcommand::Availability::Internal | muse::rcommand::Availability::API;
};
}
`;
  const REGISTER = `
namespace {
const std::vector<CommandInfo> s_commandInfos = {
    CommandInfo{
        PLAYBACK_PLAY_SELECTION_COMMAND,
        //: Command title: shown as a menu item or a button label; keep it short
        TranslatableString("command", "Play selection"),
        //: Command description: shown as a tooltip; can be a full sentence
        TranslatableString("command_description", "Play the selected time range"),
        InputSchema(),
        Decoration(IconCode::Code::PLAY_FILL),
        Availability::All
    },
    CommandInfo{
        playback::PLAYBACK_LOOP_COMMAND,
        muse::TranslatableString("command", "Loop playback"),
        muse::TranslatableString("command_description", "Loop playback"),
        InputSchema(),
        Decoration(),
        Availability::UI
    },
    makeCommandInfo<PlayFromStartCommand>(),
};
}

CommandInfo macroCommandInfo(const Macro& macro)
{
    return CommandInfo {
        makeMacroRunCommand(macro.name),
        TranslatableString::untranslatable(macro.name),
    };
}
`;

  test("reads constant-named blocks and typed commands, skipping runtime ones", () => {
    const constants = collectCommandConstants(HEADER);
    const typed = collectTypedCommands(HEADER);
    const { actions, warnings } = parseCommandsRegister(
      REGISTER,
      "playback",
      constants,
      typed,
    );
    expect(warnings).toEqual([]);
    expect(actions).toEqual([
      {
        code: "command://playback/play-from-start",
        module: "playback",
        title: "Play from start",
        description: "Play the project from the start",
        availability: "Internal|API",
      },
      {
        code: "command://playback/play-selection",
        module: "playback",
        title: "Play selection",
        description: "Play the selected time range",
        availability: "All",
      },
      {
        // Identical title and description collapse to the title only.
        code: "command://playback/toggle-loop",
        module: "playback",
        title: "Loop playback",
        description: null,
        availability: "UI",
      },
    ]);
  });

  test("warns instead of silently dropping unknown constants", () => {
    const { actions, warnings } = parseCommandsRegister(
      `CommandInfo{ MYSTERY_COMMAND, TranslatableString("command", "X") },
       makeCommandInfo<MysteryCommand>(),`,
      "m",
      new Map(),
    );
    expect(actions).toEqual([]);
    expect(warnings).toEqual([
      "m: unresolved typed command: MysteryCommand",
      "m: unresolved command constant: MYSTERY_COMMAND",
    ]);
  });
});

describe("parseAppMenu", () => {
  const CPP = `
static const ActionCode RENAME_ITEM_CODE("rename-item");

void AppMenuModel::load()
{
    MenuItemList items {
        makeFileMenu(),
        makeViewMenu()
    };

    if (globalConfiguration()->devModeEnabled()) {
        const auto diagnosticMenu = makeDiagnosticMenu();
        items << diagnosticMenu;
    }

    setItems(items);
}

MenuItem* AppMenuModel::makeFileMenu()
{
    MenuItemList recentScoresList = makeRecentProjectsItems();

    MenuItemList fileItems {
        makeMenuItem("file-new"),
        makeMenu(TranslatableString("appshell-menu-file", "Open &recent"), recentScoresList, "menu-file-open", openRecentEnabled),
        makeSeparator(),
        // makeMenuItem("commented-away"),
        makeMenu(TranslatableString("appshell-menu-clip", "Clip"), makeClipItems(), "menu-clip"),
        makeMenuItem("quit", MenuItemRole::QuitRole)
    };

    return makeMenu(TranslatableString("appshell-menu-file", "&File"), fileItems, "menu-file");
}

MenuItem* AppMenuModel::makeViewMenu()
{
    MenuItem* effectsItem = makeMenuItem("toggle-effects");

    auto spectralMenu = makeMenu(TranslatableString("appshell-menu-select", "Spectral"),
                                 makeSpectralSelectionItems(), "menu-selection-spectral");
    spectralMenu->setState(spectralMenu->state().make_disabled());

    MenuItemList viewItems {
        spectralMenu,
        makeMenu(TranslatableString("appshell-menu-skip", "Skip to"), makeSkipToItems(), "menu-skip", false),
    };

    if (effectsItem) {
        viewItems << effectsItem;
    }

    viewItems << makeSeparator()
#ifdef MUSE_MODULE_WORKSPACE
        << makeMenu(TranslatableString("appshell-menu-view", "W&orkspaces"), m_workspacesMenuModel->items(), "menu-workspaces")
#endif
        << makeMenuItem("fullscreen");

    return makeMenu(TranslatableString("appshell-menu-view", "&View"), viewItems, "menu-view");
}

MenuItem* AppMenuModel::makeDiagnosticMenu()
{
    MenuItemList items {
        makeMenuItem("diagnostic-save-diagnostic-files")
    };
    return makeMenu(TranslatableString("appshell-menu-diagnostics", "&Diagnostics"), items, "menu-diagnostic");
}

MenuItemList AppMenuModel::makeClipItems()
{
    MenuItem* renameClipItem = makeMenuItem(RENAME_ITEM_CODE, TranslatableString("appshell-menu-clip", "Rename clip"));

    MenuItemList items {
        renameClipItem,
        makeMenuItem("trim-clip")
    };

    return items;
}

MenuItemList AppMenuModel::makeSpectralSelectionItems()
{
    MenuItemList items {
        makeMenuItem("toggle-spectral-selection")
    };

    return items;
}

MenuItemList AppMenuModel::makeSkipToItems()
{
    MenuItemList items {
        makeMenuItem("skip-to-selection-start")
    };

    return items;
}

MenuItemList AppMenuModel::makeRecentProjectsItems()
{
    MenuItemList items;
    const RecentFilesList& recentFiles = recentFilesController()->recentFilesList();
    return items;
}
`;

  test("reconstructs the tree with accelerators stripped and dynamic regions marked", () => {
    const { menus, warnings } = parseAppMenu(CPP);
    expect(warnings).toEqual([]);
    expect(menus.map((m) => m.title)).toEqual(["File", "View", "Diagnostics"]);

    const file = menus[0];
    expect(file.children).toEqual([
      { type: "item", code: "file-new" },
      {
        type: "menu",
        title: "Open recent",
        id: "menu-file-open",
        children: [{ type: "dynamic", source: "recent-files" }],
      },
      { type: "separator" },
      { type: "item", code: "commented-away", commentedOut: true },
      {
        type: "menu",
        title: "Clip",
        id: "menu-clip",
        children: [
          {
            type: "item",
            code: "rename-item",
            titleOverride: "Rename clip",
          },
          { type: "item", code: "trim-clip" },
        ],
      },
      { type: "item", code: "quit" },
    ]);

    const view = menus[1];
    expect(view.children).toEqual([
      {
        type: "menu",
        title: "Spectral",
        id: "menu-selection-spectral",
        disabled: true,
        children: [{ type: "item", code: "toggle-spectral-selection" }],
      },
      {
        type: "menu",
        title: "Skip to",
        id: "menu-skip",
        disabled: true,
        children: [{ type: "item", code: "skip-to-selection-start" }],
      },
      { type: "item", code: "toggle-effects" },
      { type: "separator" },
      {
        type: "menu",
        title: "Workspaces",
        id: "menu-workspaces",
        children: [{ type: "dynamic", source: "workspaces" }],
      },
      { type: "item", code: "fullscreen" },
    ]);

    expect(menus[2].devOnly).toBe(true);
  });
});

describe("parseAppMenu (4.1 idioms)", () => {
  const CPP = `
void AppMenuModel::load()
{
    MenuItemList items {
        makeTracksMenu(),
    };
}

MenuItem* AppMenuModel::makeTracksMenu()
{
    MenuItemList tracksItems {
        makeMenuItem(trackedit::TRACKEDIT_NEW_MONO_TRACK_COMMAND),
        // makeMenuItem("remove-tracks"),
        makeSeparator(),
        makeMenu(TranslatableString("appshell-menu-mix", "Mix"), makeMixItems(), "menu-mix"),
    };

    return makeMenu(TranslatableString("appshell-menu-tracks", "&Tracks"), tracksItems, "menu-tracks");
}

MenuItemList AppMenuModel::makeMixItems()
{
    auto makeMixItem = [this](bool toNewTrack, const TranslatableString& title) {
        const CommandQuery query = make_query(trackedit::TRACKEDIT_MIX_AND_RENDER_COMMAND, {
            { trackedit::TRACKEDIT_MIX_AND_RENDER_TO_NEW_TRACK_PARAM, Val(toNewTrack) }
        });
        MenuItem* item = makeMenuItem(query, title);
        return item;
    };

    return MenuItemList {
        makeMenuItem(trackedit::TRACKEDIT_TRACK_MIX_STEREO_DOWN_TO_MONO_COMMAND),
        makeMixItem(false, {}),
        makeMixItem(true, TranslatableString("appshell-menu-mix", "Mix and render to new track")),
    };
}
`;
  const constants = collectCommandConstants(`
inline static const muse::rcommand::Command TRACKEDIT_NEW_MONO_TRACK_COMMAND("command://trackedit/new-mono-track");
inline static const muse::rcommand::Command TRACKEDIT_TRACK_MIX_STEREO_DOWN_TO_MONO_COMMAND("command://trackedit/track-mix-stereo-down-to-mono");
inline static const muse::rcommand::Command TRACKEDIT_MIX_AND_RENDER_COMMAND("command://trackedit/mix-and-render");
`);

  test("resolves namespaced Command constants, item lambdas and returned lists", () => {
    const { menus, warnings } = parseAppMenu(CPP, constants);
    expect(warnings).toEqual([]);
    expect(menus).toEqual([
      {
        type: "menu",
        title: "Tracks",
        id: "menu-tracks",
        children: [
          { type: "item", code: "command://trackedit/new-mono-track" },
          { type: "item", code: "remove-tracks", commentedOut: true },
          { type: "separator" },
          {
            type: "menu",
            title: "Mix",
            id: "menu-mix",
            children: [
              {
                type: "item",
                code: "command://trackedit/track-mix-stereo-down-to-mono",
              },
              { type: "item", code: "command://trackedit/mix-and-render" },
              {
                type: "item",
                code: "command://trackedit/mix-and-render",
                titleOverride: "Mix and render to new track",
              },
            ],
          },
        ],
      },
    ]);
  });
});

describe("parseBuiltinEffectSymbols / parseBuiltinLoader", () => {
  test("reads the Symbol declaration dialects", () => {
    const { effects, warnings } = parseBuiltinEffectSymbols(
      `
const ComponentInterfaceSymbol AmplifyEffect::Symbol { TranslatableString("effects-amplify", "Amplify") };
const ComponentInterfaceSymbol FilterCurveEq::Symbol{ wxT("Filter Curve"), TranslatableString("effects-filtercurveeq", "Filter Curve EQ") };
const ComponentInterfaceSymbol SilenceBase::Symbol
/*: noun */
{ TranslatableString("builtin-effects", "Silence", "generator") };
const ComponentInterfaceSymbol StereoToMono::Symbol { XO("Stereo To Mono") };
`,
      "fixture.cpp",
    );
    expect(warnings).toEqual([]);
    expect(effects.map((e) => e.name)).toEqual([
      "Amplify",
      "Filter Curve EQ",
      "Silence",
      "Stereo To Mono",
    ]);
  });

  test("reads registrations and view registrations", () => {
    const loader = parseBuiltinLoader(`
    static BuiltinEffectsModule::Registration< AmplifyEffect > regAmplify;
    static BuiltinEffectsModule::Registration< SilenceGenerator > regSilence;
    regView(AmplifyEffect::Symbol, u"qrc:/amplify/AmplifyView.qml");
`);
    expect(loader.registered).toEqual(["AmplifyEffect", "SilenceGenerator"]);
    expect(loader.withView).toEqual(["AmplifyEffect"]);
  });
});

describe("parseNyquistHeader", () => {
  test("reads the $-dialect", () => {
    const { effect } = parseNyquistHeader(
      `$nyquist plug-in
$version 5
$type process delayandreverb
$name (_ "Delay")
`,
      "delay.ny",
    );
    expect(effect).toEqual({
      name: "Delay",
      family: "nyquist",
      kind: "process",
      source: "delay.ny",
      subcategory: "delayandreverb",
    });
  });

  test("reads the legacy ;-dialect", () => {
    const { effect } = parseNyquistHeader(
      `;nyquist plug-in
;version 5
;type analyze nogroup
;name "Measure RMS"
`,
      "rms.ny",
    );
    expect(effect).toMatchObject({
      name: "Measure RMS",
      kind: "analyze",
      subcategory: "nogroup",
    });
  });
});

describe("parsePreferences", () => {
  test("reads makeItem entries, including wrapped QT_TRANSLATE_NOOP", () => {
    const { pages, warnings } = parsePreferences(`
    QList<PreferencePageItem*> items {
        makeItem("general", QT_TRANSLATE_NOOP("preferences", "General"), IconCode::Code::SETTINGS_COG,
                 "Preferences/GeneralPreferencesPage.qml"),

        makeItem("playback-recording", QT_TRANSLATE_NOOP("preferences",
                                                         "Playback/Recording"), IconCode::Code::MICROPHONE,
                 "Preferences/PlaybackPreferencesPage.qml"),

        makeItem("cloud", QT_TRANSLATE_NOOP("preferences", "Cloud"), IconCode::Code::CLOUD, ""),
    };
`);
    expect(warnings).toEqual([]);
    expect(pages).toEqual([
      {
        id: "general",
        title: "General",
        qmlPage: "Preferences/GeneralPreferencesPage.qml",
      },
      {
        id: "playback-recording",
        title: "Playback/Recording",
        qmlPage: "Preferences/PlaybackPreferencesPage.qml",
      },
      { id: "cloud", title: "Cloud", qmlPage: null },
    ]);
  });
});
