import type { Oc } from './kernel.js';
import type { TopAbs_ShapeEnumValues, TopoDS_Shape } from './occt-types.js';
import { at } from '../checked.js';

const MOST_MM = 250, SEW_MM = 0.01, CLEAR_MM = 0.02;

export interface Lengthening { moreMm: number; leadMm: number; end: 'min' | 'max' }

export function lengthen(oc: Oc, o: <T>(value: T) => T, solid: TopoDS_Shape, { moreMm, leadMm, end }: Lengthening): TopoDS_Shape {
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
  const moved = (shape: TopoDS_Shape, [x, y, z]: readonly [number, number, number], turn = 0, [ax, ay] = [0, 0]): TopoDS_Shape => {
    const place = o(new oc.gp_Trsf()), cos = Math.cos(turn), sin = Math.sin(turn);
    place.SetValues(cos, -sin, 0, x + ax - cos * ax + sin * ay, sin, cos, 0, y + ay - sin * ax - cos * ay, 0, 0, 1, z);
    return o(o(new oc.BRepBuilderAPI_Transform(shape, place, true)).Shape());
  };
  const joined = (bar: TopoDS_Shape, box: ReturnType<typeof boxOf>, more: number): TopoDS_Shape | null => {
    const faces = within(bar, 'TopAbs_FACE').map(face => ({ face, box: boxOf(face) })), low = box.GetZMin(), high = box.GetZMax(), middle = (low + high) / 2;
    const wide = 2 * (box.GetXMax() - box.GetXMin() + box.GetYMax() - box.GetYMin()), tall = high - low + Math.abs(more) + 1, centre = [(box.GetXMin() + box.GetXMax()) / 2, (box.GetYMin() + box.GetYMax()) / 2] as const;
    const side = (upper: boolean): TopoDS_Shape[] => {
      const level = middle + (upper ? -more : more) / 2;
      const whole = faces.filter(own => upper ? own.box.GetZMin() >= level + CLEAR_MM : own.box.GetZMax() <= level - CLEAR_MM), across = faces.filter(own => !whole.includes(own) && (upper ? own.box.GetZMax() > level : own.box.GetZMin() < level));
      const away = moved(o(o(new oc.BRepPrimAPI_MakeBox(wide, wide, tall)).Shape()), [centre[0] - wide / 2, centre[1] - wide / 2, upper ? level - tall : level]);
      return [...whole.map(own => own.face), ...within(o(o(new oc.BRepAlgoAPI_Cut(pack(across.map(own => own.face)), away, progress())).Shape()), 'TopAbs_FACE')];
    };
    const shift = more * grows, goes = moved(pack(side(end === 'max')), [0, 0, shift], 2 * Math.PI * shift / leadMm, [...centre]), sewing = o(new oc.BRepBuilderAPI_Sewing(SEW_MM, true, true, true, false));
    for (const face of [...side(end !== 'max'), ...within(goes, 'TopAbs_FACE')]) sewing.Add(face);
    sewing.Perform(progress());
    const shells = within(o(sewing.SewedShape()), 'TopAbs_SHELL');
    return sewing.NbFreeEdges() || shells.length !== 1 ? null : o(o(new oc.BRepBuilderAPI_MakeSolid(o(oc.TopoDS.Shell(at(shells, 0))))).Solid());
  };
  let bar = solid;
  for (let left = moreMm; left;) {
    const box = boxOf(bar), turns = Math.max(1, Math.floor(Math.min(MOST_MM, 0.75 * (box.GetZMax() - box.GetZMin())) / leadMm)), most = turns * leadMm, more = Math.max(-most, Math.min(most, left));
    const next = joined(bar, box, more);
    if (!next) throw new Error('A solid could not be made ' + String(moreMm) + ' mm longer');
    bar = next;
    left = Math.abs(left - more) < 1e-6 ? 0 : left - more;
  }
  return bar;
}
