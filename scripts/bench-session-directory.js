// Repeat cached owner lookups without a server or external connections.
const path=require('node:path');
const root=path.resolve(process.argv[2] || path.join(__dirname,'..'));
const {createSessionDirectory}=require(path.join(root,'core/session-directory'));
const rows=Array.from({length:5000},(_,i)=>({id:'id-'+i,title:'work '+i,project:'/demo',last:i}));
const directory=createSessionDirectory({local:()=>rows,peers:()=>[],selfId:()=> 'local'});
for(let i=0;i<4;i++){
  const start=performance.now();
  directory.snapshot();
  const lookup=performance.now();
  for(let j=0;j<2000;j++) {
    if (directory.findCached('id-'+j)?.id !== 'id-'+j) throw Error('Incorrect owner');
  }
  console.log('list_ms',(lookup-start).toFixed(2),'2000_reads_ms',(performance.now()-lookup).toFixed(2));
}
