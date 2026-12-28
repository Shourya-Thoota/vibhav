// Synthetic grade 9 cases. Data are invented for arithmetic practice and explicitly labelled.
// Every diagram is a deterministic test asset. No image or language provider is contacted.
import sharp from "sharp";

export const cases = [
  {
    id:"energy", title:"Energy in a meadow food chain", heading:"A season in the meadow",
    passage:"A class models a meadow where grasshoppers eat grass and frogs eat grasshoppers. The table shows the energy stored in new biomass at each level during one season. All estimates cover the same area. The arrows show the direction of energy transfer.",
    columns:["Trophic level","Organism","Energy (kJ per m²)"],
    rows:[["Producer","Grass","12,000"],["Primary consumer","Grasshopper","1,800"],["Secondary consumer","Frog","180"]],
    caption:"Food energy moves from the organism eaten to its consumer.",
    diagram:["Grass","Grasshopper","Frog"], labels:["Producer","Primary consumer","Secondary consumer"],
    questions:[
      ["Which organism obtains energy directly from a producer?","Frog","Grasshopper","Grass","Both consumers"],
      ["What percentage of the energy stored in new grass biomass appears in new grasshopper biomass?","1.5%","10%","15%","85%"],
      "Calculate the percentage transferred from grasshoppers to frogs. Show your calculation and compare the two transfers.",
      "A student says all the energy that did not reach frogs vanished. Use the table and one biological process to evaluate this claim."
    ],
    answers:["B   The first arrow runs from grass to grasshopper. The frog eats a consumer.","C   Dividing 1,800 by 12,000 gives 0.15. Multiplying by 100 gives 15%.",
      "The transfer is 180 ÷ 1,800 × 100 = 10%. That is 5 percentage points lower than the 15% transfer from grass to grasshoppers.",
      "Of the 1,800 kJ per m² stored in grasshoppers, 180 reached new frog biomass. The remaining 1,620 did not vanish. Some energy was released as heat during respiration, while some remained in uneaten tissue or waste."],
    rubric:["1 point for the correct ratio and percentage. 1 point for a comparison in percentage points.","1 point for a numerical comparison. 1 point for tracing energy to heat, waste or uneaten biomass."],
    caution:"Transfer efficiency varies among organisms and environments. The two different percentages here are evidence against a fixed rule.",
    revision:"Would a fixed 10% rule describe both transfers? Explain."
  },
  {
    id:"osmosis", title:"Water movement across a membrane", heading:"Three model cells",
    passage:"Each model cell starts with a 5% sucrose solution inside a flexible membrane. Water can cross the membrane, but sucrose cannot. The outside solutions are large enough that their concentrations stay nearly constant. The cells start at equal pressure and temperature.",
    columns:["Cell","Outside sucrose","Initial mass (g)","Final mass (g)"],
    rows:[["A","1%","20.0","22.4"],["B","5%","20.0","20.0"],["C","9%","20.0","18.6"]],
    caption:"Cell A at the start. Arrow width represents relative water flow.",
    questions:[
      ["Which cell shows no net change in mass?","Cell A","Cell C","Cells A and C","Cell B"],
      ["Which model best explains the change in cell C?","More water left than entered.","Sucrose entered the cell.","Water could only move inward.","All water movement stopped."],
      "Calculate the percentage change in the mass of cell A. Use the diagram and the concentrations to explain its direction.",
      "A student says no water crossed the membrane of cell B. Decide whether the mass data justify that claim and explain why."
    ],
    answers:["D   Cell B stayed at 20.0 g. The other two cells changed mass.","A   The outside solution in C contained 9% sucrose, compared with 5% inside. Net water movement was outward. Sucrose could not cross.",
      "Cell A gained 22.4 − 20.0 = 2.4 g. The percentage change was 2.4 ÷ 20.0 × 100 = 12%. At equal pressure, water moved overall from the 1% solution to the 5% solution by osmosis.",
      "The claim is unsupported. Cell B had 5% sucrose on each side. Its final mass equaled its initial mass, which is consistent with equal flows in opposite directions. Mass alone cannot show that individual molecules stopped moving."],
    rubric:["1 point for a 12% gain with work. 1 point for linking inward water movement to the concentration difference.","1 point for citing the unchanged 20.0 g. 1 point for distinguishing zero net flow from zero molecular movement."],
    caution:"Water moves in both directions. The larger inward arrow in Figure 1 shows the greater flow into cell A at the start.",
    revision:"Explain how equal flows could produce the observed result."
  },
  {
    id:"circulation", title:"Oxygen transport through the lungs", heading:"Following a sample of blood",
    passage:"A class compares oxygen content at three points along the route of blood through the lungs. The model tracks the same volume of blood at each point. Oxygen content means the volume of oxygen carried in 100 mL of blood. The arrows show blood flow.",
    columns:["Point","Location","Oxygen (mL per 100 mL blood)"],
    rows:[["P","Pulmonary artery","14"],["Q","Pulmonary vein","19"],["R","Left atrium","19"]],
    diagram:["Right ventricle","Lung capillaries","Left atrium"],labels:["P   Pulmonary artery","Q   Pulmonary vein"],
    caption:"Blood passes through lung capillaries between points P and Q.",
    questions:[
      ["Where does the measured oxygen content increase?","From P to Q","From Q to R","Only inside the left atrium","It stays constant throughout"],
      ["Which structure carries blood from the lungs toward the heart?","Pulmonary artery","Right ventricle","Pulmonary vein","Aorta"],
      "Calculate the oxygen gained by 200 mL of blood between P and Q. Show your work and explain how oxygen enters the blood.",
      "A student claims the left atrium adds oxygen to the blood. Use two measurements and the route in Figure 1 to evaluate this idea."
    ],
    answers:["A   Oxygen content rises from 14 at P to 19 at Q. Blood flows through the lung capillaries between these points.","C   The pulmonary vein carries blood from the lungs to the left atrium. Veins carry blood toward the heart.",
      "Each 100 mL of blood gains 19 − 14 = 5 mL of oxygen. Twice that blood volume gains 10 mL of oxygen. Oxygen diffuses from the air in the alveoli into the capillary blood down a partial pressure gradient.",
      "The data do not support the claim. Both Q and R contain 19 mL of oxygen per 100 mL of blood. The increase occurs before Q, as blood passes through the lung capillaries."],
    rubric:["1 point for 10 mL with work and units. 1 point for explaining diffusion from alveoli to blood.","1 point for comparing Q and R with values. 1 point for locating the increase in the lung capillaries."],
    caution:"Arteries carry blood away from the heart. The pulmonary artery carries blood with less oxygen than the pulmonary vein.",
    revision:"Identify where the measured increase actually occurs."
  }
];

export const instructions="Build one shared biology stimulus. Use references/rubric.md and preserve the curriculum data exactly.";
export const rubric="Award six points. Ask two multiple choice and two written questions. Keep answers in a separate teacher file.";
export const curriculum=c=>[c.title,c.passage,c.columns.join(" | "),...c.rows.map(row=>row.join(" | ")),c.caption,...(c.diagram||[]),...c.answers.slice(2),"Synthetic classroom model"].join("\n");

export async function diagram(c) {
  const text=(x,y,label,size=30)=>`<text x="${x}" y="${y}" text-anchor="middle" font-family="Arial, sans-serif" font-weight="bold" font-size="${size}" fill="#122632">${label}</text>`;
  const arrow=(x,to,y,width=6)=>`<path d="M${x} ${y}H${to}" stroke="#175867" stroke-width="${width}" marker-end="url(#head)"/>`;
  const cell=c.id==="osmosis";
  const heart=c.id==="circulation";
  const svg=`<svg xmlns="http://www.w3.org/2000/svg" width="1400" height="310" viewBox="0 0 1400 310">
  <defs><marker id="head" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="5" markerHeight="5" orient="auto"><path d="M0 0L8 4L0 8Z" fill="#175867"/></marker></defs>
  <rect width="1400" height="310" fill="#f2f6f7"/>
  ${cell ? `<rect x="732" y="40" width="580" height="230" rx="80" fill="#d7e9eb" stroke="#175867" stroke-width="5"/>
  ${text(230,143,"Outside solution")}${text(230,189,"1% sucrose")}${text(1110,143,"Inside cell A")}${text(1110,189,"5% sucrose")}
  ${arrow(440,942,115,10)}${arrow(942,440,212,4)}${text(565,91,"Water",26)}${text(565,250,"Water",26)}
  <path d="M674 35L743 71" stroke="#122632" stroke-width="3"/>${text(555,42,"Membrane",26)}` :
  [200,700,1200].map((x,i)=>`<rect x="${x-162}" y="90" width="324" height="128" rx="12" fill="#dceced" stroke="#175867" stroke-width="3"/>${text(x,165,c.diagram[i])}${heart?"":text(x,263,c.labels[i],26)}`).join("")+arrow(375,523,154)+arrow(875,1023,154)+(heart?text(450,57,c.labels[0],27)+text(950,57,c.labels[1],27)+text(1200,261,"Point R",26):"")}
  </svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}

export function packet(c,mode) {
  if(mode==="key") return {title:c.title,subtitle:"Teacher answer key     6 points",kind:"general",sections:[
    {heading:"Multiple choice",body:c.answers.slice(0,2).map((a,i)=>`**${i+1}   ${a.slice(0,1)}**   ${a.slice(4)}`).join("\n")},
    ...c.answers.slice(2).map((a,i)=>({heading:`Question ${i+3}`,body:a+"\n**Scoring**   "+c.rubric[i]})),
    {heading:"Teaching note",body:c.caution}
  ]};
  const revised=mode==="revision";
  return {title:c.title,kind:"worksheet",sections:[
    {heading:c.heading,body:c.passage,table:{columns:c.columns,rows:c.rows},figures:[{kind:revised?"existing":"illustration",ref:"image-1",prompt:"Draw a labeled diagram for "+c.title,caption:c.caption}]},
    {heading:"Read the model",body:"The data are simulated. Use the passage, table and Figure 1 for all four questions on the next page. Show your calculations and include units."},
    {heading:"Multiple choice",newPage:true,body:"Circle one answer for each question. Each is worth 1 point.\n"+c.questions.slice(0,2).map(([q,...choices],i)=>"**"+(i+1)+"   "+q+"**\n"+choices.map((a,j)=>"     "+'ABCD'[j]+".  "+a).join("\n")).join("\n")},
    {heading:"Written responses",answerSpace:true,body:"Each response is worth 2 points.\n3. "+c.questions[2]+"\n4. "+c.questions[3]+(revised?" "+c.revision:"")}
  ]};
}
