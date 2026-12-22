#!/usr/bin/env node

var program = require("commander");
var path = require("path");
var fs = require("fs");
var packager = require("./Packager.js");
var Table = require("easy-table");


program
	.option('-p, --project <filename>', "Use a different project manifest other than ./m28n.json")
	.option('-i, --project-id <identifier>', "Use a different project identifier")
	.option('-t, --token <token>', "Account token to use")
	.option('--override <json>', "Overrides contents of the manifest with this")
	.option('--local', "Use local api server (for debugging purposes)")
;

program.parse(process.argv);
program.project = program.project || "./m28n.json";

var cmdi = 0;

function defaultAPICallback(err, httpResponse, body){
	if(err) fatal(err);
	console.log("API replied with:", body);
	
	// api() passes a fetch Response, uploadPackage() an http.IncomingMessage
	var status = httpResponse.status || httpResponse.statusCode;
	if(status < 200 || status > 299) process.exit(1);
}

function fatal(err){
	console.error(err);
	process.exit(1);
}

function getAPIBaseURL(){
	if(program.local){
		return "http://localhost:8080";
	}
	
	var url = "";
	if(process.env["M28N_API_INSECURE"] != "true"){
		url += "https://";
	}else{
		url += "http://";
	}
	
	url += process.env["M28N_API_HOST"] || "api.n.m28.io";
	
	if(process.env["M28N_API_PORT"]){
		url += ":" + process.env["M28N_API_PORT"];
	}
	
	return url;
}

function getToken(){
	if(!program.token && !process.env["M28N_ACCOUNT_TOKEN"]){
		fatal("Use either --token or define M28N_ACCOUNT_TOKEN");
	}
	
	return program.token || process.env["M28N_ACCOUNT_TOKEN"];
}

// Calls the API with the account token, then cb(err, res, body) with the body as text.
// A non-empty string body is sent as JSON.
function api(method, urlPath, body, cb){
	var headers = { 'Authorization': 'AccountToken ' + getToken() };
	if(typeof body == 'string'){
		if(body.length > 0) headers['Content-Type'] = 'application/json';
		// As a Buffer, so fetch doesn't add a text/plain Content-Type
		body = Buffer.from(body);
	}

	fetch(getAPIBaseURL() + urlPath, { method: method, headers: headers, body: body })
		.then(function(res){
			return res.text().then(function(text){ return [res, text]; });
		})
		.then(function(r){ cb(null, r[0], r[1]); }, function(err){ cb(err); });
}

// POSTs the package file and manifest as multipart/form-data, streaming the file from disk,
// then cb(err, res, body) like api(). This uses http(s) directly because fetch holds a whole
// FormData body in memory, which is too much for large packages.
function uploadPackage(urlPath, filename, manifestJSON, cb){
	var done = false;
	function finish(err, res, body){
		if(done) return;
		done = true;
		cb(err, res, body);
	}

	var boundary = "----m28n" + require("crypto").randomBytes(12).toString("hex");
	var head = Buffer.from(
		"--" + boundary + "\r\n" +
		'Content-Disposition: form-data; name="package"; filename="' + path.basename(filename) + '"\r\n' +
		"Content-Type: application/octet-stream\r\n" +
		"\r\n"
	);
	var tail = Buffer.from(
		"\r\n" +
		"--" + boundary + "\r\n" +
		'Content-Disposition: form-data; name="manifest"\r\n' +
		"\r\n" +
		manifestJSON + "\r\n" +
		"--" + boundary + "--\r\n"
	);

	var url = new URL(getAPIBaseURL() + urlPath);
	var req = require(url.protocol == "https:" ? "https" : "http").request(url, {
		method: "POST",
		headers: {
			'Authorization': 'AccountToken ' + getToken(),
			'Content-Type': 'multipart/form-data; boundary=' + boundary,
			'Content-Length': head.length + fs.statSync(filename).size + tail.length,
		},
	}, function(res){
		var chunks = [];
		res.on("data", function(c){ chunks.push(c); });
		res.on("end", function(){ finish(null, res, Buffer.concat(chunks).toString()); });
		res.on("error", finish);
	});
	req.on("error", finish);

	req.write(head);
	var file = fs.createReadStream(filename);
	file.on("error", function(err){ req.destroy(); finish(err); });
	file.on("end", function(){ req.end(tail); });
	file.pipe(req, { end: false });
}

function accept(str){
	if(program.args[cmdi] == str){
		++cmdi;
		return true;
	}else{
		return false;
	}
}

function demand(desc){
	if(typeof program.args[cmdi] != 'string'){
		fatal(desc);
	}
	
	return program.args[cmdi++];
}

function manifest(){
	var manifestStr;
	try {
		manifestStr = fs.readFileSync(program.project, "utf8");
	}catch(e){
		fatal("Failed to open " + program.project);
	}
	
	var manifestObj;
	try {
		manifestObj = JSON.parse(require('strip-json-comments')(manifestStr));
	}catch(e){
		fatal("Failed to parse manifest, it isn't valid JSON: " + e);
	}
	
	if(program.projectId) manifestObj.project = program.projectId;
	if(program.override){
		var obj;
		try {
			obj = JSON.parse(program.override);
		}catch(e){
			fatal("Failed to parse JSON in --override: " + e);
		}
		
		for(var i in obj){
			manifestObj[i] = obj[i];
		}
	}
	
	return manifestObj;
}

function help(){
	console.log([
		"m28n deploy -- Deploys the current project",
		"m28n deploy manifest [version] -- Updates the manifest of a specific version, or the current if none is specified",
		"m28n status -- Prints the status of the current project",
		"m28n servers -- Prints all servers associated with the current project",
		"m28n logs -- Prints some logs m28n generates internally referring to this project",
		"m28n env <env_json> -- Sets the environment variables that all servers use (write-only, useful for storing tokens)",
		"m28n create <identifier> -- Creates a new project",
		"m28n version -- Prints the current deployed version",
		"m28n rollback [version] -- Rolls back the current version to another version",
		"m28n linode -- Changes the linode API key associated with the account",
		"m28n vultr -- Changes the vultr API key associated with the account",
		"m28n digitalocean -- Changes the Digital Ocean API key associated with the account",
	].join("\n"));
}

function projectIdentifier(){
	if(program.projectId) return program.projectId;
	var m = manifest();
	if(typeof m.project != 'string') fatal("Project manifest must have a \"project\" key");
	return m.project;
}

function hasMoreArgs(){
	return cmdi < program.args.length;
}

function eoa(){
	if(hasMoreArgs()){
		fatal("Unexpected arguments: " + program.args.slice(cmdi).join(', '));
	}
}

function grabObject(body){
	if(body == null) throw new Error("request body was " + body);
	if(typeof body != 'string') return body;
	try {
		return JSON.parse(body);
	}catch(e){
		fatal("Failed to parse JSON from API: " + body);
	}
}

function question(str, cb){
	var readline = require("readline");
	var rl = readline.createInterface({
		input: process.stdin,
		output: process.stdout
	});

	rl.question(str, function(answer){
		cb(answer);
		rl.close();
	});
}

function renderTables(err, res, body){
	if(err) return fatal(err);
	
	var obj = grabObject(body);
	if(!obj.tables) return fatal("API replied with unexpected response: " + body);
	
	obj.tables.forEach(function(data){
		var t = new Table();
		
		data.values.forEach(function(row){
			row.forEach(function(_, i){
				t.cell(data.headers[i], row[i]);
			});
			
			t.newRow();
		});
		
		console.log(t.toString());
	});
}

function withCurrentVersion(fn){
	console.log("Fetching current version...");
	api("GET", "/project/" + projectIdentifier() + "/version", undefined, function(err, res, body){
		if(err) fatal(err);

		var obj = grabObject(body);
		if(!obj.version) fatal("Couldn't identify current version in API reply: " + body);
		
		console.log("Current version is " + obj.version);
		fn(obj.version);
	});
}

if(accept("deploy")){
	if(accept("manifest")){
		
		var updateManifest = function(version){
			console.log("Updating manifest...");
			
			api("PUT", "/project/" + projectIdentifier() + "/manifest",
				JSON.stringify({ version: version, manifest: manifest() }), defaultAPICallback);
		}
		
		if(hasMoreArgs()){
			var version = demand("You must provide a version to rollback to");
			if(version != (version|0).toString()) fatal("Version must be an integer");
			eoa();
			updateManifest(version);
		}else{
			eoa();
			withCurrentVersion(updateManifest);
			
		}
	}else{
		eoa();
		getToken(); // Makes sure we have an account token before we pack things up
		
		var manifestObj = manifest();
		
		// So we can package from that directory
		process.chdir(path.dirname(program.project));
		
		if(!manifestObj.package || !Array.isArray(manifestObj.package)){
			fatal("Manifest should have a top level array of strings called 'package'");
		}
		
		for(var i = 0; i < manifestObj.length; ++i){
			if(typeof manifestObj[i] != 'string'){
				fatal("Manifest should have a top level array of strings called 'package'");
			}
		}
		
		console.log("Packaging up...");
		packager(manifestObj.package, false, function(err, res){
			if(err) return fatal(err);
			
			console.log("Package created at " + res.filename);
				
			console.log("Sending request to API...");
			uploadPackage("/project/", res.filename, JSON.stringify(manifestObj), defaultAPICallback);
		});
	}
	
	
}else if(accept("status")){
	eoa();
	
	api("GET", "/project/" + projectIdentifier() + "/status/", undefined, renderTables);
}else if(accept("servers")){
	eoa();
	
	api("GET", "/project/" + projectIdentifier() + "/servers/", undefined, renderTables);
}else if(accept("logs")){
	eoa();
	
	api("GET", "/project/" + projectIdentifier() + "/logs", undefined, function(err, res, body){
		if(err) return fatal(err);
		
		var obj = grabObject(body);
		if(typeof obj.logs != "string") return fatal("API replied with unexpected response: " + body);
		
		if(obj.logs.length == 0){
			console.log("No logs found");
		}else{
			console.log(obj.logs);
		}
	});
}else if(accept("linode")){
	eoa();
	question("Linode API key: ", function(key){
		api("PUT", "/account/linodeKey", JSON.stringify({ key: key }), defaultAPICallback);
	});
}else if(accept("vultr")){
	eoa();
	question("Vultr API key: ", function(key){
		api("PUT", "/account/vultrKey", JSON.stringify({ key: key }), defaultAPICallback);
	});
}else if(accept("digitalocean")){
	eoa();
	question("Digital Ocean API key: ", function(key){
		api("PUT", "/account/digitaloceanKey", JSON.stringify({ key: key }), defaultAPICallback);
	});
} else if(accept("create")){
	var identifier = demand("You must provide an identifier");
	eoa();
	api("PUT", "/project/" + identifier, "", defaultAPICallback);
}else if(accept("env")){
	var env = demand("You must provide an environment");
	eoa();
	api("PUT", "/project/" + projectIdentifier() + "/env", env, defaultAPICallback);
}else if(accept("version")){
	eoa();
	api("GET", "/project/" + projectIdentifier() + "/version", undefined, defaultAPICallback);
}else if(accept("rollback")){
	var rollbackTo = function(version){
		api("PUT", "/project/" + projectIdentifier() + "/version",
			JSON.stringify({ version: version|0 }), defaultAPICallback);
	}
	
	if(hasMoreArgs()){
		var version = demand("You must provide a version to rollback to");
		if(version != (version|0).toString()) fatal("Version must be an integer");
		eoa();
		rollbackTo(version);
	}else{
		eoa();
		
		withCurrentVersion(function(curVersion){
			rollbackTo(curVersion - 1);
		});
	}
}else if(accept("account")){
	if(accept("create")){
		eoa();
		
		api("POST", "/account/", "", defaultAPICallback);
	}else if(accept("projects")){
		api("GET", "/account/projects", undefined, function(err, res, body){
			if(err) return fatal(err);
			
			var obj = grabObject(body);
			if(!obj.projects) return fatal("API replied with unexpected response: " + body);
			
			if(obj.projects.length == 0){
				console.log("Account doesn't have any projects");
			}else{
				var t = new Table();
				
				obj.projects.sort(function(a, b){ return a.id < b.id ? -1 : 1; });
				obj.projects.forEach(function(project){
					project.versions.sort(function(a, b){ return a.num - b.num; });
					project.versions.forEach(function(version){
						t.cell("Project", project.id);
						t.cell("Version", version.num);
						t.cell("State", version.state);
						t.cell("Num Services", version.numServices);
						t.newRow();
					})
				});
				
				console.log(t.toString());
			}
			
		});
	}else{
		help();
	}
}else{
	help();
	eoa();
}

