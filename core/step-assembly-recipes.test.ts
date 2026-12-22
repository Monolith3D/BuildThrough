import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { MatrixDocument } from './build-resolve.js';
import type { CadRecipe, ManifestPart, RecipeVersionOverlay } from './step-assembly/adapter.js';
import { must } from './checked.js';

globalThis.location = ({ search: '?builder=1', pathname: '/builder.html', hostname: 'localhost', href: 'http://localhost:8785/builder.html' }) as unknown as Location;

const { setMatrix } = await import('./state-matrix.js');
const { setProject } = await import('./state-project.js');
const { setModel } = await import('./state-model.js');
const { datasetRow, listGuide } = await import('./state-doubles.support.ts');
const {
  RECIPE_LINK,
  applyRecipeOverlay,
  fetchRowRecipes,
  isCadRecipe,
  isRecipeVersionOverlay,
  recipePartLink,
  recipeVersionLink,
  rowStepLink,
  subassemblyFileLabel,
  subassemblyFolderLabel,
} = await import('./step-assembly/adapter.js');
const { checkDatasetRow, RECIPE_VERSION_RE } = await import('./dataset-schema.js');
const { IDENTITY } = await import('./step-assembly/assembler.js');
const { captureStepAssemblyContext, linksStepFiles, LOCAL_RECIPE_VERSION_PARAM, SOURCE_MIRROR, stepSourceUrl } = await import('./step-assembly/client.js');
const { stationFilesAdapter, stationFilesStepManifest } = await import('./step-assembly/adapters/station-files.js');
const { matrixBuildConfigs } = await import('./build-lanes.js');
const { currentBuild, guideOf } = await import('./build-projects.js');
const { hiddenParts } = await import('./configure-hidden.js');

const translationMatrix = (x: number, y: number, z: number): number[] => [1, 0, 0, x, 0, 1, 0, y, 0, 0, 1, z, 0, 0, 0, 1];
const sourceUrl = (url: string): string | null => stepSourceUrl(url, false, null);

test('recipePartLink resolves part STEPs for top-level repos, nested project folders, relative links, and local ?stepSource URLs', () => {
  const motionLink = 'https://github.com/ExampleOrg/Motion_CAD/blob/main/CAD/Recipes/Front_left/Printed_2WD_FL_6mm.json';
  const kitLink = 'https://github.com/ExampleOrg/Hardware_Kits/blob/main/CAD/Recipes/Z_joint/Kit_Hybrid_FL_9mm_A.json';
  const nestedLink = 'https://github.com/ExampleOrg/Addons/blob/main/Duct_Pack/CAD/Recipes/compact_panel_mount.json';
  const rawNestedLink = 'https://raw.githubusercontent.com/ExampleOrg/Addons/main/Duct_Pack/CAD/Recipes/wide_fixed_mount.json';
  const localTopLink = 'http://127.0.0.1:8801/Motion_CAD/CAD/Recipes/Front_left/Printed_2WD_FL_6mm.json';
  const localNestedLink = 'http://127.0.0.1:8801/Addons/Duct_Pack/CAD/Recipes/compact_panel_mount.json';

  assert.equal(
    recipePartLink(motionLink, 'CAD/Parts/FDM printed/[a]_Front_left_idler.step'),
    'https://github.com/ExampleOrg/Motion_CAD/blob/main/CAD/Parts/FDM%20printed/%5Ba%5D_Front_left_idler.step',
  );
  assert.equal(
    stepSourceUrl(recipePartLink(motionLink, 'CAD/Parts/FDM printed/Motor mount.step'), true, 'http://127.0.0.1:8801/'),
    'http://127.0.0.1:8801/Motion_CAD/CAD/Parts/FDM%20printed/Motor%20mount.step',
  );
  assert.equal(
    recipePartLink(kitLink, 'CAD/Parts/CNC milled/KIT9-ZJA.step'),
    'https://github.com/ExampleOrg/Hardware_Kits/blob/main/CAD/Parts/CNC%20milled/KIT9-ZJA.step',
  );
  assert.equal(
    recipePartLink(nestedLink, 'CAD/Parts/Metal printed/compact_duct.step'),
    'https://github.com/ExampleOrg/Addons/blob/main/Duct_Pack/CAD/Parts/Metal%20printed/compact_duct.step',
  );
  assert.equal(
    stepSourceUrl(recipePartLink(nestedLink, 'CAD/Parts/Metal printed/compact_duct.step'), false, null),
    SOURCE_MIRROR + 'ExampleOrg/Addons/main/Duct_Pack/CAD/Parts/Metal%20printed/compact_duct.step',
  );
  assert.equal(
    stepSourceUrl(recipePartLink(nestedLink, 'CAD/Parts/Metal printed/compact_duct.step'), true, 'http://127.0.0.1:8801'),
    'http://127.0.0.1:8801/Addons/Duct_Pack/CAD/Parts/Metal%20printed/compact_duct.step',
  );
  assert.equal(
    recipePartLink(rawNestedLink, 'CAD/Parts/Sheet metal/wide_plate_3mm.step'),
    'https://raw.githubusercontent.com/ExampleOrg/Addons/main/Duct_Pack/CAD/Parts/Sheet%20metal/wide_plate_3mm.step',
  );
  assert.equal(
    recipePartLink(localTopLink, 'CAD/Parts/Standard/M3x8 SHCS.step'),
    'http://127.0.0.1:8801/Motion_CAD/CAD/Parts/Standard/M3x8%20SHCS.step',
  );
  assert.equal(
    recipePartLink(localNestedLink, 'CAD/Parts/Metal printed/compact_duct.step'),
    'http://127.0.0.1:8801/Addons/Duct_Pack/CAD/Parts/Metal%20printed/compact_duct.step',
  );
  assert.equal(
    recipePartLink('CAD/Recipes/Front_left/Printed_2WD_FL_6mm.json', 'CAD/Parts/Standard/M3x8 SHCS.step'),
    'CAD/Parts/Standard/M3x8%20SHCS.step',
  );

  assert.equal(RECIPE_LINK.test(motionLink), true);
  assert.equal(RECIPE_LINK.test(nestedLink), true);
  assert.equal(RECIPE_LINK.test('https://github.com/ExampleOrg/Motion_CAD/blob/main/CAD/Front_left/Printed_2WD_FL_6mm.step'), false);
  assert.equal(rowStepLink({ files: [{ url: 'https://github.com/ExampleOrg/Motion_CAD/blob/main/STLs/a.stl' }, { url: motionLink }] }), motionLink);
  assert.equal(subassemblyFileLabel(motionLink), 'Printed 2WD FL 6mm');
  assert.equal(subassemblyFolderLabel(motionLink), 'Front left');
  assert.equal(subassemblyFileLabel(nestedLink), 'compact panel mount');
  assert.equal(subassemblyFolderLabel(nestedLink), 'CAD');
});

test('linksStepFiles recognizes CAD/Recipes/*.json matrices without legacy STEP links', () => {
  const recipeOnly = {
    rows: [
      { files: [{ url: 'https://github.com/ExampleOrg/Addons/blob/main/Duct_Pack/STLs/compact_duct.stl' }] },
      { files: [{ url: 'https://github.com/ExampleOrg/Addons/blob/main/Duct_Pack/CAD/Recipes/compact_panel_mount.json' }] },
    ],
  };
  assert.equal(linksStepFiles(recipeOnly), true);
  assert.equal(linksStepFiles({ rows: [{ files: [{ url: 'files/CAD/Recipes/compact_panel_mount.json' }] }] }, 'https://builder.example.test/builder'), true);
  assert.equal(linksStepFiles({ rows: [{ files: [{ url: 'https://other.example.test/CAD/Recipes/compact_panel_mount.json' }] }] }, 'https://builder.example.test/builder'), false);
  assert.equal(linksStepFiles({ rows: [{ files: [{ url: 'https://github.com/ExampleOrg/Motion_CAD/blob/main/CAD/other.json' }] }] }), false);
});

test('applyRecipeOverlay composes version chains with wildcard partSwaps and recipeOverrides', () => {
  const baseXY: CadRecipe = {
    format: 'cad-recipe-v1',
    recipe: 'XY_left/Printed_AWD_9mm',
    station: 'XY_left',
    variant: 'Printed_AWD_9mm',
    channel: 'public',
    status: 'released',
    parts: { 'XY_joint_lower_r15': 1, 'M3x8 SHCS': 2, 'Old_spacer': 1 },
    files: {
      'XY_joint_lower_r15': 'CAD/Parts/FDM printed/XY_joint_lower_r15.step',
      'M3x8 SHCS': 'CAD/Parts/Standard/M3x8 SHCS.step',
      'Old_spacer': 'CAD/Parts/FDM printed/Old_spacer.step',
    },
    instances: [
      { part: 'XY_joint_lower_r15', name: 'XY_joint_lower_r15:1', group: 'Body', m: translationMatrix(10, 20, 30) },
      { part: 'M3x8 SHCS', name: 'M3x8 SHCS:1', group: 'Hardware/Screws', m: translationMatrix(1, 2, 3) },
      { part: 'M3x8 SHCS', name: 'M3x8 SHCS:2', group: 'Hardware/Screws', m: translationMatrix(4, 5, 6) },
      { part: 'Old_spacer', name: 'Old_spacer:1', m: translationMatrix(0, 0, 5) },
    ],
  };
  const untouchedFront: CadRecipe = {
    format: 'cad-recipe-v1',
    recipe: 'Front_left/Printed_AWD_FL_9mm',
    station: 'Front_left',
    variant: 'Printed_AWD_FL_9mm',
    channel: 'public',
    status: 'released',
    parts: { 'Front_mount_r15': 1, 'M3x8 SHCS': 1 },
    files: {
      'Front_mount_r15': 'CAD/Parts/FDM printed/Front_mount_r15.step',
      'M3x8 SHCS': 'CAD/Parts/Standard/M3x8 SHCS.step',
    },
    instances: [
      { part: 'Front_mount_r15', name: 'Front_mount_r15:1', m: [...IDENTITY] },
      { part: 'M3x8 SHCS', name: 'M3x8 SHCS:1', m: translationMatrix(0, 0, 10) },
    ],
  };

  assert.equal(isCadRecipe(baseXY), true);
  assert.equal(isCadRecipe({ recipe: 'bad', files: [], instances: [] }), false);

  const v15Public: RecipeVersionOverlay = {
    format: 'recipe-version-v1',
    version: '1.5-public',
    channel: 'public',
    extends: null,
    partSwaps: [],
    recipeOverrides: {},
  };
  const v16Dev: RecipeVersionOverlay = {
    format: 'recipe-version-v1',
    version: '1.6-dev',
    channel: 'dev',
    extends: '1.5-public',
    partSwaps: [
      {
        matchRecipes: ['XY_*/Printed_*', 'XY_?/Sheet_*', '[!F]*/Special_*'],
        replacePart: 'XY_joint_lower_r15',
        withPart: 'XY_joint_lower_r16',
        file: 'CAD/Parts/FDM printed/XY_joint_lower_r16.step',
        transform: translationMatrix(0, 0, 1.5),
        renameInstance: true,
        status: 'in-dev',
      },
    ],
    recipeOverrides: {
      'XY_left/Printed_AWD_9mm': {
        removeParts: ['Old_spacer'],
        addInstances: [
          { part: 'M3_washer', name: 'M3_washer:1', group: 'Hardware', m: translationMatrix(1, 2, 2.5) },
        ],
        files: {
          'M3_washer': 'CAD/Parts/Standard/M3_washer.step',
        },
        notes: 'Double washer stack replaces legacy spacer.',
      },
    },
  };

  const snapshotBefore = JSON.stringify(baseXY);
  const xyPublic = applyRecipeOverlay(baseXY, [v15Public]);
  assert.equal(xyPublic.version, '1.5-public');
  assert.equal(xyPublic.channel, 'public');
  assert.equal(xyPublic.status, 'released');
  assert.deepEqual(xyPublic.resolvedFromVersions, ['1.5-public']);
  assert.deepEqual(xyPublic.parts, { 'M3x8 SHCS': 2, 'Old_spacer': 1, 'XY_joint_lower_r15': 1 });

  const xyDev = applyRecipeOverlay(baseXY, [v15Public, v16Dev]);
  assert.equal(JSON.stringify(baseXY), snapshotBefore, 'applyRecipeOverlay does not mutate input');
  assert.equal(xyDev.version, '1.6-dev');
  assert.equal(xyDev.channel, 'dev');
  assert.equal(xyDev.status, 'in-dev');
  assert.equal(xyDev.notes, 'Double washer stack replaces legacy spacer.');
  assert.deepEqual(xyDev.resolvedFromVersions, ['1.5-public', '1.6-dev']);
  assert.deepEqual(xyDev.parts, { 'M3_washer': 1, 'M3x8 SHCS': 2, 'XY_joint_lower_r16': 1 });
  assert.deepEqual(Object.keys(xyDev.files), ['M3_washer', 'M3x8 SHCS', 'XY_joint_lower_r16']);
  assert.equal(xyDev.files['XY_joint_lower_r16'], 'CAD/Parts/FDM printed/XY_joint_lower_r16.step');
  assert.equal(xyDev.files['XY_joint_lower_r15'], undefined);
  assert.equal(xyDev.files['Old_spacer'], undefined);
  const swapped = must(xyDev.instances.find(i => i.part === 'XY_joint_lower_r16'), 'swapped XY joint');
  assert.equal(swapped.name, 'XY_joint_lower_r16:1');
  assert.deepEqual(swapped.m, translationMatrix(10, 20, 31.5));

  const frontDev = applyRecipeOverlay(untouchedFront, [v15Public, v16Dev]);
  assert.equal(frontDev.version, '1.6-dev');
  assert.equal(frontDev.channel, 'dev');
  assert.equal(frontDev.status, 'released', 'untouched station keeps released status');
  assert.deepEqual(frontDev.parts, { 'Front_mount_r15': 1, 'M3x8 SHCS': 1 });
  assert.deepEqual(frontDev.files, untouchedFront.files);
  assert.deepEqual(frontDev.instances, untouchedFront.instances);

  const replaced = applyRecipeOverlay(untouchedFront, [{
    version: '1.7-test',
    recipeOverrides: {
      'Front_left/Printed_AWD_FL_9mm': {
        replaceInstances: [{ part: 'New_only', name: 'New_only:1', m: [...IDENTITY] }],
        files: { 'New_only': 'CAD/Parts/FDM printed/New_only.step', 'Unused_part': 'CAD/Parts/Standard/Unused.step' },
        status: 'experimental',
      },
    },
  }]);
  assert.equal(replaced.status, 'experimental');
  assert.deepEqual(replaced.parts, { 'New_only': 1 });
  assert.deepEqual(replaced.files, { 'New_only': 'CAD/Parts/FDM printed/New_only.step' });
});

test('fetchRowRecipes loads winning recipe links in parallel and applies version overlays', async () => {
  const xyLink = 'https://github.com/ExampleOrg/Motion_CAD/blob/main/CAD/Recipes/XY_left/Printed_AWD_9mm.json';
  const unusedLink = 'https://github.com/ExampleOrg/Motion_CAD/blob/main/CAD/Recipes/Rear_left/Unused.json';
  const baseXY: CadRecipe = {
    recipe: 'XY_left/Printed_AWD_9mm',
    status: 'released',
    files: { 'Old': 'CAD/Parts/FDM printed/Old.step' },
    instances: [{ part: 'Old', name: 'Old:1', m: [...IDENTITY] }],
  };
  const overlay: RecipeVersionOverlay = {
    version: '1.6-dev',
    channel: 'dev',
    partSwaps: [{
      matchRecipes: 'XY_*/Printed_*',
      replacePart: 'Old',
      withPart: 'New',
      file: 'CAD/Parts/FDM printed/New.step',
      renameInstance: true,
      status: 'in-dev',
    }],
  };
  const matrix = {
    rows: [
      { id: 'win-xy', kind: 'subassembly', files: [{ url: xyLink }] },
      { id: 'lose-rear', kind: 'subassembly', files: [{ url: unusedLink }] },
    ],
  } as unknown as NonNullable<Parameters<typeof fetchRowRecipes>[0]['matrix']>;
  const requested: string[] = [];
  const fetched = await fetchRowRecipes(
    {
      matrix,
      sourceUrl,
      fetchJson: async (url: string) => {
        requested.push(url);
        return baseXY;
      },
    },
    { config: {}, rows: ['win-xy'] },
    [overlay],
  );
  assert.deepEqual(requested, [must(sourceUrl(xyLink), 'xy raw url')]);
  const resolved = must(fetched.get(xyLink), 'resolved XY recipe');
  assert.equal(resolved.status, 'in-dev');
  assert.deepEqual(resolved.parts, { 'New': 1 });
  assert.equal(resolved.files['New'], 'CAD/Parts/FDM printed/New.step');
  assert.equal(fetched.has(unusedLink), false);
});

test('stationFilesStepManifest and stationFilesAdapter support recipes across configs matching legacy behavior', async () => {
  const variantByCode: Record<string, string> = {
    '1-P': 'compact_panel_mount',
    '1-E': 'compact_extrusion_mount',
    '5-P': 'wide_panel_mount',
    '5-FI': 'wide_fixed_mount',
    '5-FL': 'wide_flying_mount',
  };
  const makeAddonMatrix = (toRecipe: boolean): MatrixDocument => {
    const ext = toRecipe ? 'json' : 'step';
    const sub = toRecipe ? 'CAD/Recipes' : 'CAD';
    return {
      schema: 2,
      axes: [
        { id: 'size', label: 'Size', values: [{ code: '1', label: 'Compact', default: true }, { code: '5', label: 'Wide' }] },
        { id: 'mount', label: 'Mount', values: [{ code: 'P', label: 'Panel', default: true }, { code: 'E', label: 'Extrusion' }, { code: 'FI', label: 'Fixed' }, { code: 'FL', label: 'Flying' }] },
      ],
      rows: [
        { id: 'opt-size-1', kind: 'option', optAxis: 'size', optCode: '1', cells: { mount: { FI: 'out', FL: 'out' } } },
        { id: 'opt-size-5', kind: 'option', optAxis: 'size', optCode: '5', cells: { mount: { E: 'out' } } },
        ...Object.entries(variantByCode).map(([code, variant]) => {
          const [sizeCode, mountCode] = code.split('-');
          return {
            id: `row-${variant}`,
            name: variant,
            section: 'Ducts',
            cells: {
              size: { '1': sizeCode === '1' ? 'need' : 'out', '5': sizeCode === '5' ? 'need' : 'out' },
              mount: {
                P: mountCode === 'P' ? 'need' : 'out',
                E: mountCode === 'E' ? 'need' : 'out',
                FI: mountCode === 'FI' ? 'need' : 'out',
                FL: mountCode === 'FL' ? 'need' : 'out',
              },
            },
            occurrences: [`occ-${variant}`],
            files: [{ url: `https://github.com/ExampleOrg/Addons/blob/main/Duct_Pack/${sub}/${variant}.${ext}` }],
          };
        }),
      ],
    } as unknown as MatrixDocument;
  };

  const legacyMatrix = makeAddonMatrix(false);
  const recipeMatrix = makeAddonMatrix(true);
  const addonParts: ManifestPart[] = [
    ...Object.values(variantByCode).map(variant => ({
      occId: `occ-${variant}`,
      comp: `${variant}_duct`,
      path: `Ducts:1+${variant}_duct:1`,
      m: [...IDENTITY],
    })),
    { occId: 'occ-context-frame', comp: 'Context_frame', path: 'Context:1+Context_frame:1', m: [...IDENTITY] },
  ];
  const guide = listGuide({ hidden: [{ parts: ['occ|occ-context-frame'] }] });

  setMatrix('MAT', legacyMatrix);
  setProject('DS', datasetRow({ project: 'duct-pack', base: 'variants/projects/duct-pack/' }));
  setProject('projKey', 'duct-pack');
  setModel('registry', new Map());

  const hiddenIn = (config: Record<string, string>) => { const build = currentBuild(config); return hiddenParts(build, { ...guideOf(build), guide }, addonParts); };
  assert.equal(linksStepFiles(recipeMatrix), true, 'recipe-only addon matrix links CAD files');

  const allowed = matrixBuildConfigs(legacyMatrix) as Record<string, string>[];
  assert.equal(allowed.length, 5, 'all 5 addon configs');

  const recipes = new Map<string, CadRecipe>();
  for (const config of allowed) {
    const code = `${config.size}-${config.mount}`;
    const variant = must(variantByCode[code], code);
    const link = `https://github.com/ExampleOrg/Addons/blob/main/Duct_Pack/CAD/Recipes/${variant}.json`;
    const ductM = translationMatrix(12.5, -8.25, 44);
    const screwM1 = translationMatrix(0, 10, 5);
    const screwM2 = translationMatrix(0, -10, 5);
    const recipe: CadRecipe = {
      format: 'cad-recipe-v1',
      recipe: variant,
      station: '',
      variant,
      channel: 'public',
      status: 'released',
      files: {
        [`${variant}_duct`]: `CAD/Parts/Metal printed/${variant}_duct.step`,
        'M3x8 BHCS': 'CAD/Parts/Standard/M3x8 BHCS.step',
      },
      instances: [
        { part: `${variant}_duct`, name: `${variant}_duct:1`, m: ductM },
        { part: 'M3x8 BHCS', name: 'M3x8 BHCS:1', group: 'Hardware', m: screwM1 },
        { part: 'M3x8 BHCS', name: 'M3x8 BHCS:2', group: 'Hardware', m: screwM2 },
      ],
    };
    recipes.set(link, recipe);

    const legacy = stationFilesStepManifest({
      config, hidden: hiddenIn(config), matrix: legacyMatrix, parts: addonParts, guide, sourceUrl, name: 'Duct Pack',
    });
    const recManifest = stationFilesStepManifest({
      config, hidden: hiddenIn(config), matrix: recipeMatrix, parts: addonParts, guide, sourceUrl, name: 'Duct Pack', recipes,
    });

    assert.deepEqual(recManifest.missing, legacy.missing, `${code}: missing matches legacy (empty)`);
    assert.deepEqual(recManifest.hidden, legacy.hidden, `${code}: hidden context matches legacy`);
    assert.deepEqual(recManifest.input.parts, []);
    assert.equal(recManifest.size, null);

    const expectedBase = SOURCE_MIRROR + 'ExampleOrg/Addons/main/Duct_Pack/CAD/Parts/';
    const ductSource = must(recManifest.input.sources.find(s => s.label === `${variant}_duct`), `${code}: duct source`);
    assert.equal(ductSource.url, expectedBase + `Metal%20printed/${encodeURIComponent(variant + '_duct.step')}`);
    assert.equal(ductSource.folder, 'CAD');
    assert.deepEqual(ductSource.group, ['CAD', variant.replace(/_/g, ' ')]);
    assert.deepEqual(ductSource.seats, [ductM]);

    const screwSource = must(recManifest.input.sources.find(s => s.label === 'M3x8 BHCS'), `${code}: screw source`);
    assert.equal(screwSource.url, expectedBase + 'Standard/M3x8%20BHCS.step');
    assert.deepEqual(screwSource.group, ['CAD', variant.replace(/_/g, ' '), 'Hardware']);
    assert.deepEqual(screwSource.seats, [screwM1, screwM2]);

    const fetched: string[] = [];
    const adapterOut = await stationFilesAdapter.manifest({
      project: 'duct-pack',
      base: 'variants/projects/duct-pack/',
      label: 'Duct Pack',
      config,
      build: null,
      hidden: hiddenIn(config),
      matrix: recipeMatrix,
      parts: addonParts,
      guide,
      smartObjects: null,
      sourceUrl,
      nameOf: comp => comp,
      fetchJson: async (url: string) => {
        fetched.push(url);
        for (const [k, v] of recipes) if (sourceUrl(k) === url) return v;
        throw new Error('404 ' + url);
      },
    });
    assert.deepEqual(fetched, [must(sourceUrl(link), 'recipe raw url')]);
    assert.deepEqual(adapterOut.missing, []);
    assert.deepEqual(adapterOut.hidden, legacy.hidden);
    assert.equal(adapterOut.input.sources.length, 2);
  }

  const hidden = hiddenIn({ size: '1', mount: 'P' });
  assert.ok(hidden.hidden.size > 0);
  const broken = stationFilesStepManifest({
    config: { size: '1', mount: 'P' }, hidden, matrix: recipeMatrix, parts: addonParts, guide, sourceUrl,
    name: 'Duct Pack', recipes: new Map(),
  });
  assert.deepEqual(broken.input.sources, []);
  assert.deepEqual(broken.missing, [{ what: 'compact panel mount', file: 'compact panel mount', reason: 'its recipe could not be read' }]);
});

test('recipe and overlay validators reject path traversal, version links, bad matrices, and malformed schemas', () => {
  const motionLink = 'https://github.com/ExampleOrg/Motion_CAD/blob/main/CAD/Recipes/Front_left/Printed_2WD_FL_6mm.json';
  const versionUrl = 'https://github.com/ExampleOrg/Motion_CAD/blob/main/CAD/Recipes/versions/1.6-dev.json';
  assert.equal(RECIPE_LINK.test('CAD/Recipes/Front_left/Printed_2WD_FL_6mm.json'), true);
  assert.equal(RECIPE_LINK.test(versionUrl), false);
  assert.equal(RECIPE_LINK.test('CAD/Recipes/versions/1.5-public.json'), false);
  assert.equal(linksStepFiles({ rows: [{ files: [{ url: versionUrl }] }] }), false);

  assert.equal(recipeVersionLink(motionLink, '1.6-dev'), versionUrl);
  assert.equal(recipeVersionLink('CAD/Recipes/compact.json', '1.5-public'), 'CAD/Recipes/versions/1.5-public.json');
  assert.equal(recipeVersionLink(motionLink, '../escape'), '');
  assert.equal(recipeVersionLink(motionLink, 'bad/slash'), '');
  assert.equal(recipePartLink(motionLink, '../secret.step'), '');
  assert.equal(recipePartLink(motionLink, 'CAD/Parts/../../secret.step'), '');
  assert.equal(recipePartLink(motionLink, '/etc/passwd'), '');
  assert.equal(recipePartLink(motionLink, 'https://evil.example/part.step'), '');
  assert.equal(recipePartLink(motionLink, 'CAD\\Parts\\a.step'), '');

  const validRecipe: CadRecipe = {
    recipe: 'Station/Base',
    files: { PartA: 'CAD/Parts/Printed/PartA.step' },
    instances: [{ part: 'PartA', name: 'PartA:1', m: [...IDENTITY], c: [0, 0, 0] }],
  };
  assert.equal(isCadRecipe(validRecipe), true);
  assert.equal(isCadRecipe({ ...validRecipe, recipe: '   ' }), false);
  assert.equal(isCadRecipe({ ...validRecipe, files: { PartA: '../escape.step' } }), false);
  assert.equal(isCadRecipe({ ...validRecipe, files: { PartA: 'CAD/Parts/not-a-step.json' } }), false);
  assert.equal(isCadRecipe({ ...validRecipe, instances: [{ part: 'PartA', name: 'PartA:1', m: [1, 0, 0] }] }), false);
  assert.equal(isCadRecipe({ ...validRecipe, instances: [{ part: 'PartA', name: 'PartA:1', m: [...IDENTITY.slice(0, 15), 2] }] }), false);
  assert.equal(isCadRecipe({ ...validRecipe, instances: [{ part: 'PartA', name: 'PartA:1', m: [...IDENTITY], c: [1, Number.NaN, 0] }] }), false);

  const validOverlay: RecipeVersionOverlay = {
    version: '1.6-dev',
    channel: 'dev',
    extends: '1.5-public',
    partSwaps: [{
      matchRecipes: ['Station/*'],
      replacePart: 'PartA',
      withPart: 'PartB',
      file: 'CAD/Parts/Printed/PartB.step',
      transform: translationMatrix(0, 0, 1),
      renameInstance: true,
    }],
    recipeOverrides: {
      'Station/Base': {
        removeParts: ['OldPart'],
        addInstances: [{ part: 'Washer', name: 'Washer:1', m: [...IDENTITY] }],
        files: { Washer: 'CAD/Parts/Standard/Washer.step' },
      },
    },
  };
  assert.equal(isRecipeVersionOverlay(validOverlay), true);
  assert.equal(isRecipeVersionOverlay({ ...validOverlay, version: '../bad' }), false);
  assert.equal(isRecipeVersionOverlay({ ...validOverlay, extends: 'a/b' }), false);
  assert.equal(isRecipeVersionOverlay({ ...validOverlay, partSwaps: [{ replacePart: 'A', withPart: 'B', file: '../bad.step' }] }), false);
  assert.equal(isRecipeVersionOverlay({ ...validOverlay, partSwaps: [{ replacePart: 'A', withPart: 'B', transform: [1, 2, 3] }] }), false);
  assert.equal(isRecipeVersionOverlay({ ...validOverlay, recipeOverrides: { X: { files: { A: 'CAD/Parts/bad.json' } } } }), false);

  assert.equal(RECIPE_VERSION_RE.test('1.6-dev'), true);
  assert.equal(RECIPE_VERSION_RE.test('../1.6'), false);
  const baseRow = {
    project: 'sample', projectLabel: 'Sample', label: 'Sample',
    manifest: 'variants/projects/sample/manifest.json',
    base: 'variants/projects/sample/',
    lib: 'variants/projects/sample/shared.glb',
    appearances: 'variants/projects/sample/appearances.json',
    derivedDir: 'variants/projects/sample/derived/',
    seq: 'variants/projects/sample/seq.json',
    instanced: true,
    derived: { bom: true, provenance: true },
  };
  assert.doesNotThrow(() => checkDatasetRow('sample', { ...baseRow, recipeVersion: '1.6-dev' }, 'variants/'));
  assert.throws(() => checkDatasetRow('sample', { ...baseRow, recipeVersion: '../bad' }, 'variants/'), /recipeVersion/);
});

test('stationFilesAdapter wires recipeOverlays and recipeVersion extends chains', async () => {
  const xEndstopLink = 'https://github.com/ExampleOrg/Motion_CAD/blob/main/CAD/Recipes/X_endstop/X_endstop.json';
  const baseRecipe: CadRecipe = {
    recipe: 'X_endstop/X_endstop',
    files: { 'X_endstop_body': 'CAD/Parts/FDM printed/X_endstop_body.step' },
    instances: [{ part: 'X_endstop_body', name: 'X_endstop_body:1', m: [...IDENTITY] }],
  };
  const v15Public: RecipeVersionOverlay = {
    version: '1.5-public',
    channel: 'public',
    extends: null,
    partSwaps: [{
      matchRecipes: 'X_endstop/*',
      replacePart: 'X_endstop_body',
      withPart: 'X_endstop_body_r15',
      file: 'CAD/Parts/FDM printed/X_endstop_body_r15.step',
      renameInstance: true,
    }],
  };
  const v16Dev: RecipeVersionOverlay = {
    version: '1.6-dev',
    channel: 'dev',
    extends: '1.5-public',
    partSwaps: [{
      matchRecipes: 'X_endstop/*',
      replacePart: 'X_endstop_body_r15',
      withPart: 'X_endstop_body_r16',
      file: 'CAD/Parts/FDM printed/X_endstop_body_r16.step',
      transform: translationMatrix(0, 0, 2),
      renameInstance: true,
    }],
  };
  const versionDocs = new Map<string, unknown>([
    [must(sourceUrl(recipeVersionLink(xEndstopLink, '1.5-public')), 'v15 url'), v15Public],
    [must(sourceUrl(recipeVersionLink(xEndstopLink, '1.6-dev')), 'v16 url'), v16Dev],
  ]);
  const recipeMatrix = {
    axes: [{ id: 'size', values: [{ code: '1', default: true }] }],
    rows: [{ id: 'row-a', section: 'Main', occurrences: ['occ-a'], files: [{ url: xEndstopLink }] }],
  } as unknown as MatrixDocument;

  const fetchWithVersions = async (path: string): Promise<unknown> => {
    if (versionDocs.has(path)) return versionDocs.get(path);
    if (sourceUrl(xEndstopLink) === path) return baseRecipe;
    throw new Error('HTTP 404 ' + path);
  };

  const replaced = await stationFilesAdapter.manifest({
    project: 'addon', base: 'variants/projects/addon/', label: 'Addon', config: { size: '1' }, build: { config: { size: '1' }, rows: ['row-a'] }, hidden: { hidden: new Set(), outOfBuild: new Set(['occ-a']) },
    matrix: recipeMatrix, parts: [{ occId: 'occ-a', comp: 'X_endstop_body', path: 'Main:1+X_endstop_body:1', m: [...IDENTITY] }], smartObjects: null, sourceUrl, nameOf: comp => comp, fetchJson: fetchWithVersions,
  });
  assert.deepEqual([replaced.input.sources, replaced.missing], [[], []], 'a station whose parts the other project replaces brings no file');

  const versionedResult = await stationFilesAdapter.manifest({
    project: 'addon', base: 'variants/projects/addon/', label: 'Addon',
    config: { size: '1' }, build: { config: { size: '1' }, rows: ['row-a'] }, hidden: { hidden: new Set(), outOfBuild: new Set() },
    matrix: recipeMatrix,
    parts: [{ occId: 'occ-a', comp: 'X_endstop_body', path: 'Main:1+X_endstop_body:1', m: [...IDENTITY] }],
    smartObjects: null, recipeVersion: '1.6-dev',
    sourceUrl, nameOf: comp => comp, fetchJson: fetchWithVersions,
  });
  assert.deepEqual(versionedResult.missing, []);
  const swapped = must(versionedResult.input.sources.find(s => s.url.endsWith('/CAD/Parts/FDM%20printed/X_endstop_body_r16.step')), 'v16 swapped part');
  assert.equal(swapped.partName, 'X endstop body r16');

  const directOverlayResult = await stationFilesAdapter.manifest({
    project: 'addon', base: 'variants/projects/addon/', label: 'Addon',
    config: { size: '1' }, build: { config: { size: '1' }, rows: ['row-a'] }, hidden: { hidden: new Set(), outOfBuild: new Set() },
    matrix: recipeMatrix,
    parts: [{ occId: 'occ-a', comp: 'X_endstop_body', path: 'Main:1+X_endstop_body:1', m: [...IDENTITY] }],
    smartObjects: null, recipeOverlays: [v15Public, v16Dev],
    sourceUrl, nameOf: comp => comp, fetchJson: fetchWithVersions,
  });
  assert.deepEqual(directOverlayResult.missing, []);
  assert.ok(directOverlayResult.input.sources.some(s => s.url.endsWith('/CAD/Parts/FDM%20printed/X_endstop_body_r16.step')));

  await assert.rejects(
    () => fetchRowRecipes(
      { matrix: recipeMatrix, sourceUrl, fetchJson: fetchWithVersions, recipeVersion: '9.9-missing' },
      { config: { size: '1' }, rows: ['row-a'] },
    ),
    /could not be loaded/,
  );

  const cyclicDocs = new Map<string, unknown>([
    [must(sourceUrl(recipeVersionLink(xEndstopLink, 'loop-a')), 'loop-a'), { version: 'loop-a', extends: 'loop-b' }],
    [must(sourceUrl(recipeVersionLink(xEndstopLink, 'loop-b')), 'loop-b'), { version: 'loop-b', extends: 'loop-a' }],
  ]);
  await assert.rejects(
    () => fetchRowRecipes(
      {
        matrix: recipeMatrix, sourceUrl, recipeVersion: 'loop-a',
        fetchJson: async url => { if (cyclicDocs.has(url)) return cyclicDocs.get(url); throw new Error('404'); },
      },
      { config: { size: '1' }, rows: ['row-a'] },
    ),
    /cycle/i,
  );

  const brokenParentDocs = new Map<string, unknown>([
    [must(sourceUrl(recipeVersionLink(xEndstopLink, 'child-only')), 'child'), { version: 'child-only', extends: 'missing-parent' }],
  ]);
  await assert.rejects(
    () => fetchRowRecipes(
      {
        matrix: recipeMatrix, sourceUrl, recipeVersion: 'child-only',
        fetchJson: async url => { if (brokenParentDocs.has(url)) return brokenParentDocs.get(url); throw new Error('404'); },
      },
      { config: { size: '1' }, rows: ['row-a'] },
    ),
    /missing-parent/,
  );

  const prevLocation = globalThis.location;
  try {
    setMatrix('MAT', recipeMatrix);
    setProject('DS', datasetRow({ project: 'addon', base: 'variants/projects/addon/', stepAdapter: 'station-files', recipeVersion: '1.5-public' }));
    setProject('projKey', 'addon');
    globalThis.location = ({ search: '?builder=1', pathname: '/builder.html', hostname: 'example.test', href: 'https://example.test/builder.html?builder=1' }) as unknown as Location;
    assert.equal(captureStepAssemblyContext()?.recipeVersion, '1.5-public');
    globalThis.location = ({ search: `?builder=1&${LOCAL_RECIPE_VERSION_PARAM}=1.6-dev`, pathname: '/builder.html', hostname: 'localhost', href: `http://localhost:8785/builder.html?builder=1&${LOCAL_RECIPE_VERSION_PARAM}=1.6-dev` }) as unknown as Location;
    assert.equal(captureStepAssemblyContext()?.recipeVersion, '1.6-dev');
    globalThis.location = ({ search: `?builder=1&${LOCAL_RECIPE_VERSION_PARAM}=1.6-dev`, pathname: '/builder.html', hostname: 'example.test', href: `https://example.test/builder.html?builder=1&${LOCAL_RECIPE_VERSION_PARAM}=1.6-dev` }) as unknown as Location;
    assert.equal(captureStepAssemblyContext()?.recipeVersion, '1.5-public', 'query param override is local-only');
  } finally {
    globalThis.location = prevLocation;
  }
});
