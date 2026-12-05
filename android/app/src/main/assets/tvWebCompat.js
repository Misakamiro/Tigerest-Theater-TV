(() => {
    if (!Array.prototype.at) Object.defineProperty(Array.prototype, 'at', {configurable:true,writable:true,value(index) {
        const i = Math.trunc(index) || 0; return this[i < 0 ? this.length + i : i];
    }});
    if (!Object.hasOwn) Object.hasOwn = (object, key) => Object.prototype.hasOwnProperty.call(object,key);
    if (!String.prototype.replaceAll) Object.defineProperty(String.prototype, 'replaceAll', {configurable:true,writable:true,value(search,replacement) {
        if (search instanceof RegExp) { if(!search.global) throw new TypeError('Expected global RegExp'); return this.replace(search,replacement); }
        return this.replace(new RegExp(String(search).replace(/[.*+?^${}()|[\]\\]/g,'\\$&'),'g'),replacement);
    }});
    const probe = document.createElement('div');
    if(probe.replaceChildren) probe.replaceChildren('a','b');
    if(probe.textContent !== 'ab') for(const type of [Element,Document,DocumentFragment])
        Object.defineProperty(type.prototype,'replaceChildren',{configurable:true,writable:true,value(...nodes){
            const fragment=document.createDocumentFragment(); fragment.append(...nodes);
            while(this.firstChild)this.removeChild(this.firstChild); this.appendChild(fragment);
        }});
})();
