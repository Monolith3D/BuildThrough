import type { Oc } from './kernel.js';
import type { TopAbs_ShapeEnumValues, TopoDS_Shape } from './occt-types.js';
import { at } from '../checked.js';

const MOST_MM = 250, SEW_MM = 0.01, CLEAR_MM = 0.02, PLACES = [0, 0.3, -0.3, 0.6, -0.6, 0.9, -0.9];

/**
 * How a solid is made longer along the Z of its own coordinates. `repeats` is the stretch of it, from and to in mm, that looks the same everywhere apart from
 * its turn about `axis`, one turn in `leadMm`. The joints lie in that stretch only, and `end` moves away.
 */
export interface Lengthening { moreMm: number; leadMm: number; axis: readonly [number, number]; repeats: readonly [number, number]; end: 'min' | 'max' }

export function lengthen(oc: Oc, o: <T>(value: T) => T, solid: TopoDS_Shape, { name, moreMm, leadMm, axis, repeats: [from, to], end }: Lengthening & { name: string }): TopoDS_Shape {
  const refuse = (why: string): never => { throw new Error(`${name} cannot be made ${String(moreMm)} mm longer: ${why}`); };
  if (![moreMm, leadMm, from, to, ...axis].every(Number.isFinite)) refuse('a size of it is not a number');
  if (leadMm <= 0) refuse('one turn has to be longer than 0 mm');
  const progress = () => o(new oc.Message_ProgressRange()), grows = end === 'max' ? 1 : -1;
  const within = (shape: TopoDS_Shape, kind: keyof TopAbs_ShapeEnumValues): TopoDS_Shape[] => {
    const out: TopoDS_Shape[] = [], explorer = o(new oc.TopExp_Explorer(shape, oc.TopAbs_ShapeEnum[kind]));
    while (explorer.More()) {
      out.push(o(explorer.Current()));
      explorer.Next();
    }
    return out;
  };
  const boxOf = (shape: TopoDS_Shape) => { const box = o(new oc.Bnd_Box()); oc.BRepBndLib.Add(shape, box, false); return box; };
  const pack = (faces: readonly TopoDS_Shape[]): TopoDS_Shape => {
    const out = o(new oc.TopoDS_Compound()), builder = o(new oc.TopoDS_Builder());
    builder.MakeCompound(out);
    for (const face of faces) builder.Add(out, face);
    return out;
  };
  const moved = (shape: TopoDS_Shape, [x, y, z]: readonly [number, number, number], turn = 0, [ax, ay]: readonly [number, number] = [0, 0]): TopoDS_Shape => {
    const place = o(new oc.gp_Trsf()), cos = Math.cos(turn), sin = Math.sin(turn);
    place.SetValues(cos, -sin, 0, x + ax - cos * ax + sin * ay, sin, cos, 0, y + ay - sin * ax - cos * ay, 0, 0, 1, z);
    return o(o(new oc.BRepBuilderAPI_Transform(shape, place, true)).Shape());
  };
  const valid = (shape: TopoDS_Shape, geometry: boolean) => o(new oc.BRepCheck_Analyzer(shape, geometry, false)).IsValid();
  const joined = (bar: TopoDS_Shape, middle: number, more: number): TopoDS_Shape | null => {
    const faces = within(bar, 'TopAbs_FACE').map(face => ({ face, box: boxOf(face) })), box = boxOf(bar);
    const wide = 2 * (box.GetXMax() - box.GetXMin() + box.GetYMax() - box.GetYMin()), tall = box.GetZMax() - box.GetZMin() + Math.abs(more) + 1, centre = [(box.GetXMin() + box.GetXMax()) / 2, (box.GetYMin() + box.GetYMax()) / 2] as const;
    const side = (upper: boolean): TopoDS_Shape[] => {
      const level = middle + (upper ? -more : more) / 2;
      const whole = faces.filter(own => upper ? own.box.GetZMin() >= level + CLEAR_MM : own.box.GetZMax() <= level - CLEAR_MM), across = faces.filter(own => !whole.includes(own) && (upper ? own.box.GetZMax() > level : own.box.GetZMin() < level));
      const away = moved(o(o(new oc.BRepPrimAPI_MakeBox(wide, wide, tall)).Shape()), [centre[0] - wide / 2, centre[1] - wide / 2, upper ? level - tall : level]);
      return [...whole.map(own => own.face), ...within(o(o(new oc.BRepAlgoAPI_Cut(pack(across.map(own => own.face)), away, progress())).Shape()), 'TopAbs_FACE')];
    };
    const shift = more * grows, goes = moved(pack(side(end === 'max')), [0, 0, shift], 2 * Math.PI * shift / leadMm, axis), sewing = o(new oc.BRepBuilderAPI_Sewing(SEW_MM, true, true, true, false));
    for (const face of [...side(end !== 'max'), ...within(goes, 'TopAbs_FACE')]) sewing.Add(face);
    sewing.Perform(progress());
    const sewn = o(sewing.SewedShape()), shells = within(sewn, 'TopAbs_SHELL'), joint = middle + shift / 2;
    if (sewing.NbFreeEdges() || shells.length !== 1) return null;
    // A cut can leave a sliver of a face the kernel calls invalid. All other faces are those of the file, moved.
    const touching = within(sewn, 'TopAbs_FACE').filter(face => { const own = boxOf(face); return own.GetZMin() < joint + CLEAR_MM && own.GetZMax() > joint - CLEAR_MM; });
    return touching.every(face => valid(face, true)) ? o(o(new oc.BRepBuilderAPI_MakeSolid(o(oc.TopoDS.Shell(at(shells, 0))))).Solid()) : null;
  };
  const whole = boxOf(solid), room = (low: number, high: number) => high - low - 2 * CLEAR_MM, rest = (mm: number) => Math.abs(mm) < 1e-6 ? 0 : mm;
  let bar = solid, low = from, high = to, left = rest(moreMm);
  if (left) {
    if (from < whole.GetZMin() || to > whole.GetZMax()) refuse('the stretch that repeats is not on it');
    if (room(from, to) <= Math.max(0, -left)) refuse('the stretch that repeats is too short');
  }
  // Every joint but the last is a number of whole turns, where a turn fits. The last one takes what is left, so any length can be made.
  while (left) {
    const most = Math.min(MOST_MM, room(low, high)), more = Math.abs(left) <= most ? left : Math.sign(left) * (Math.floor(most / leadMm) * leadMm || most);
    // The stretch repeats, so a joint that does not come out well can stand a little higher or lower.
    const spare = Math.min(leadMm, (room(low, high) - Math.abs(more)) / 2);
    let next: TopoDS_Shape | null = null;
    for (const off of spare > CLEAR_MM ? PLACES : [0]) if ((next = joined(bar, (low + high) / 2 + off * spare, more))) break;
    bar = next ?? refuse('its two halves do not close');
    if (end === 'max') high += more; else low -= more;
    left = rest(left - more);
  }
  const solids = within(bar, 'TopAbs_SOLID'), made = solids[0], volume = o(new oc.GProp_GProps());
  if (made) oc.BRepGProp.VolumeProperties(made, volume, true, false, false);
  // The geometry of every face takes the kernel ten seconds and more for a long thread, and only the joints made new ones.
  return made && solids.length === 1 && volume.Mass() > 0 && valid(made, false) ? made : refuse('it is not one closed solid');
}
